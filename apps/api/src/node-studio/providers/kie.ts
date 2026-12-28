import { nativeFunctionRoute } from "../../llm-native-functions.js";
import {
  buildNativeFunctionBody,
  readNativeFunctionSse,
  parseNativeFunctionResult,
  NativeCompletedNonpublishable,
} from "./kie-gemini-native.js";
import { returnedLlmCalls, type LlmReturnedCall } from "../llm-tool-results.js";
import { CapabilityEnvelopeError } from "../capability-envelope.js";
import { llmResponseTimeoutMs } from "../llm-execution-policy.js";
// Kie provider client for node runs. Same conventions as the reviewed
// image-generation.ts client: unified jobs/createTask + jobs/recordInfo,
// managed-secret key first, fail-closed environment gate.
// NO test calls are made by this module during development (paid usage is the
// owner's to trigger manually). STUDIO_RUNS_ENABLED=1 is required to start runs.

import { requestKieCapability, CapabilityProviderRejected } from "./capability-http.js";
const DEFINITE_LLM_REFUSAL_CODES = new Set([400, 401, 402, 429]);

export class KieRejected extends Error {} // provider definitely refused: nothing to charge

import {
  ProviderCompletedNonpublishable,
  providerSecret,
  type GenerationProvider,
  type LlmMediaInput,
  type LlmUsage,
} from "./provider.js";
import { readKieLlmSse, SseProviderEnvelope } from "./kie-llm-sse.js";
const kieKey = () => providerSecret("kie-api-key", "KIE_API_KEY");

const apiBase = () => process.env.KIE_API_BASE ?? "https://api.kie.ai";

export async function kieCreateTask(body: { model: string; input: Record<string, unknown> }): Promise<string> {
  const response = await fetch(`${apiBase()}/api/v1/jobs/createTask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || (data.code && data.code !== 200)) {
    // A 5xx may or may not have created the task: unknown acceptance, never auto-resend.
    if (response.status >= 500) throw new Error(`生成サービスが一時的に利用できません (provider ${response.status})`);
    throw new KieRejected(`生成を開始できませんでした: ${String(data.msg ?? response.statusText).slice(0, 200)}`);
  }

  const taskId = String(data.data?.taskId ?? "");
  if (!taskId) throw new Error("Kie createTask returned no taskId");
  return taskId;
}

export async function kieTaskInfo(taskId: string): Promise<any> {
  const response = await fetch(`${apiBase()}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
    headers: { Authorization: `Bearer ${await kieKey()}` },
    signal: AbortSignal.timeout(20000),
  });
  const data: any = await response.json();
  if (!response.ok || data.code !== 200) throw new Error(`Kie task status: ${data.msg ?? response.statusText}`);
  return data.data ?? {};
}

export function kieTaskState(data: any): string {
  return String(data?.state ?? "").toLowerCase();
}

// Actual provider usage reported on the task. null = unknown: never treat as 0,
// never guess a bill (settlement goes pending_usage instead).
export function kieCreditsConsumed(data: any): number | null {
  const raw = data?.creditsConsumed;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function kieOutputUrls(data: any): string[] {
  const result = typeof data?.resultJson === "string" ? safeParse(data.resultJson) : (data?.resultJson ?? {});
  const urls = result?.resultUrls;
  return Array.isArray(urls) ? urls.filter((u: unknown) => typeof u === "string" && u.startsWith("https://")) : [];
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

// LLM billing + wire contracts are registry-driven (chat-models.ts): every
// executable model carries its verified settlement and wire shape; models
// without exact verified accounting never reach this adapter.
import {
  chatModel,
  llmActiveTokenRates,
  type ChatModelDef,
  type LlmMediaInputKind,
  type LlmRunSettings,
} from "../../chat-models.js";

// KIE credits owed for a call with known token usage, per the owner rate card.
// DERIVED amount (published rates x self-reported usage), NOT a provider-rendered
// credit total. Some Responses examples include credits_consumed; where that
// field is schema-required (claude-messages) settlement uses it instead (see
// kieChatCompletion). Null when the model has no qualified token rates.
// Exact integer arithmetic: rates are scaled to integers (x2 for the 0.5
// cached rate) over 2,000,000 so no precision is lost to arbitrary rounding
// (1 cached token = 0.0000005 credits exactly).
export function llmCreditsForUsage(modelId: string, usage: LlmUsage, now: Date = new Date()): number | null {
  const def = chatModel(modelId);
  if (!def || def.settlement.kind !== "token-rates") return null;
  // Stale promotional rates never produce a charge (review 2026-11-09):
  // after the owner-stated validity window the derived amount would be an
  // unverifiable price, so this refuses -> the caller settles pending_usage.
  // Post-promotion cards (2026-11-27): once the replacement card's validFrom
  // passes, derivation uses THAT card selected by the same wall clock, so a
  // long-running process switches cards at the boundary without a restart.
  const rates = llmActiveTokenRates(def, now);
  if (!rates) return null;
  const r = def.settlement;
  const cached = r.cachedField === "unbilled" ? 0 : usage.cachedInputTokens; // required + on-hit bill cached at the cached rate
  const uncached = usage.inputTokens - cached; // validated >= 0 in parseLlmUsage
  const cachedRate = rates.cachedInputPer1M ?? rates.inputPer1M;
  const numerator =
    uncached * (rates.inputPer1M * 2) + cached * (cachedRate * 2) + usage.outputTokens * (rates.outputPer1M * 2);
  return numerator / 2_000_000;
}

// Strict usage extraction (lead API8 review): every field must be a non-negative
// integer, cached must be <= input, and anything absent or malformed (including
// null, which Number() would coerce to 0) makes the WHOLE usage unknown - the
// caller settles pending_usage rather than guessing zeros into a bill.
// cachedField is the registry-declared per-model contract:
//  - "required": the model bills cached tokens at a separate rate, so the
//    cached count must be EXPLICITLY present (security review 2026-11-04):
//    absent is unknown usage - never an assumed 0.
//  - "unbilled": the owner card states input/output rates only; ALL input
//    tokens bill at the input rate, so cached detail is not needed for
//    billing. Still read when present, for the record; absence means 0 by the
//    owner-stated rule, not by assumption.
//  - "provider-settled": billing comes from credits_consumed; usage is parsed
//    strictly for the record only (claude: cache_read maps to cached;
//    cache_creation has no LlmUsage slot and never reaches billing).
//  - "on-hit" (kimi, review 2026-11-09): the docs state the input breakdown
//    object is "Returned when a cache hit occurs." Its ABSENCE is therefore
//    the documented no-hit case -> cached 0 from explicit source semantics.
//    A PRESENT breakdown with missing/invalid cached_tokens is unknown usage.
export function parseLlmUsage(
  u: any,
  cachedField: "required" | "unbilled" | "provider-settled" | "on-hit",
  ceiling: number,
): LlmUsage | null {
  if (!u || typeof u !== "object") return null;
  const rawInput = u.prompt_tokens ?? u.input_tokens;
  const rawOutput = u.completion_tokens ?? u.output_tokens;
  const details = u.prompt_tokens_details ?? u.input_tokens_details;
  const rawCached = details?.cached_tokens ?? u.cache_read_input_tokens;
  const onHitAbsent = cachedField === "on-hit" && details === undefined;
  const fields =
    cachedField === "required" || (cachedField === "on-hit" && !onHitAbsent)
      ? [rawInput, rawOutput, rawCached]
      : onHitAbsent
        ? [rawInput, rawOutput]
        : [rawInput, rawOutput, ...(rawCached === undefined ? [] : [rawCached])];
  // Safe non-negative integers only: no coercion (Number(null)===0 accepts garbage),
  // no floats, nothing beyond 2^53-1 (a 1e9 cached claim vs 10 input is an attack, not usage).
  if (!fields.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) return null;
  const inputTokens = rawInput as number,
    outputTokens = rawOutput as number;
  const cachedInputTokens =
    cachedField === "required"
      ? (rawCached as number)
      : onHitAbsent
        ? 0
        : typeof rawCached === "number"
          ? rawCached
          : 0;
  if (cachedInputTokens > inputTokens) return null; // internally inconsistent: unknown, not Math.max(0)
  // Context window covers input AND output combined (security 2026-11-04): per-field checks
  // would let 2M total through a documented bound.
  if (inputTokens > ceiling || outputTokens > ceiling || inputTokens + outputTokens > ceiling) return null; // anomaly guard: quarantine, never bill
  return { inputTokens, outputTokens, cachedInputTokens };
}

const LLM_USAGE_CEILING_DEFAULT = 1_000_000;

function llmUsageCeiling(def: ChatModelDef): number {
  const env = Number(process.env.STUDIO_LLM_TOKEN_CEILING);
  if (Number.isSafeInteger(env) && env > 0) return env;
  return def.contextTokens ?? LLM_USAGE_CEILING_DEFAULT;
}

// KIE documents HTTP-200 error envelopes as well as error objects (grok owner
// page: "402 insufficient credits or 429 rate limited can come back with HTTP
// status 200, so check the response body"). Applies to every chat shape.
function checkLlmEnvelope(response: Response, data: any): void {
  const bodyCode =
    typeof data?.code === "number"
      ? data.code
      : typeof data?.code === "string" && /^\d{3}$/.test(data.code)
        ? Number(data.code)
        : undefined;
  if (response.status >= 500 || (bodyCode !== undefined && bodyCode >= 500))
    throw new Error("LLMサービスの応答を確認できませんでした");
  if (data?.code !== undefined && bodyCode === undefined) throw new Error("LLMサービスの応答コードが不正です");
  if (!response.ok || data?.error || (bodyCode !== undefined && bodyCode !== 200)) {
    const code = bodyCode ?? response.status;
    if (!DEFINITE_LLM_REFUSAL_CODES.has(code)) throw new Error("LLMサービスの受付結果を確認できませんでした");
    throw new KieRejected(
      `LLM呼び出しに失敗しました: ${String(data?.error?.message ?? data?.msg ?? response.statusText).slice(0, 200)}`,
    );
  }
}

// Synchronous LLM call over Kie (registry: chat-models.ts). One adapter, three
// documented wire shapes; the registry entry selects the shape and the billing
// contract. Usage missing/malformed from the response -> null -> the caller
// settles pending_usage. A completed-but-unpublishable terminal response keeps
// its usage evidence via ProviderCompletedNonpublishable.
// These checks describe the implemented wire encoder, not provider acceptance.
export function assertLlmMediaMappable(shape: string, media?: LlmMediaInput[]): void {
  if (shape === "claude-messages" && media?.length)
    throw new Error("This message encoder cannot represent attached media; no input was sent.");
  if (shape === "openai-responses" && media?.some((item) => item.kind !== "image"))
    throw new Error("This response encoder cannot represent non-image media; no input was sent.");
}

export function buildKieLlmBody(modelId: string, prompt: string, media?: LlmMediaInput[], settings?: LlmRunSettings) {
  const def = chatModel(modelId);
  if (!def) throw new Error("未対応のLLMモデルです。");
  assertLlmMediaMappable(def.shape, media);
  const path =
    def.shape === "openai-chat" ? "chat/completions" : def.shape === "openai-responses" ? "responses" : "messages";
  // stream is registry-driven (def.sse, set only where the model's own docs
  // page documents SSE): streamed calls keep the connection active while the
  // model works, so slow generations no longer sit on an idle connection that
  // dies around ~120s (RCV review 2026-11-09: two real deepseek calls needing
  // >120s were cut at 125-128s with no usable response; all sub-100s calls
  // succeeded; app fetch budget is 15 min). Buffered behavior is unchanged
  // for models without the flag.
  const body: Record<string, unknown> = { stream: def.sse === true };
  if (def.modelInBody) body.model = def.providerId;
  if (def.shape === "claude-messages") {
    // https://docs.kie.ai/market/claude/<model>: model, messages, stream,
    // thinkingFlag. max_tokens is omitted on purpose (review 2026-11-09):
    // the docs say "Optional Claude output token limit. Leave empty to use
    // the default of 4096", so omission IS the documented default - no
    // arbitrary cap and no invented higher bound. A completion that hits
    // the provider default comes back stop_reason max_tokens and is handled
    // as nonpublishable below (usage + credits preserved).
    // The current messages encoder implements plain text only.
    // assertLlmMediaMappable prevents silent media loss here.
    body.messages = [{ role: "user", content: prompt }];
    if (settings?.thinking !== undefined) body.thinkingFlag = settings.thinking;
    if (settings?.effort !== undefined) body.reasoning_effort = settings.effort;
  } else if (def.shape === "openai-responses") {
    // e.g. https://docs.kie.ai/market/deepseek-v4-1-flash (2026-11-09): mixed
    // input_text + input_image parts in one user message; image_url takes a
    // publicly reachable URL (signed GET URLs qualify). The docs show image
    // parts only, and the registry declares image-only mediaInputs for every
    // responses-shape model, so only images reach this mapping (the guard
    // above rejects any other kind before it is dropped).
    body.input = media?.length
      ? [
          {
            role: "user",
            content: [
              { type: "input_text", text: prompt },
              ...media.map((m) => ({ type: "input_image", image_url: m.url })),
            ],
          },
        ]
      : prompt;
    if (settings?.effort !== undefined) body.reasoning = { effort: settings.effort };
    if (settings?.thinking !== undefined) body.thinkingFlag = settings.thinking;
  } else {
    // openai-chat (chat/completions): text + image_url content parts;
    // reasoning_effort per the model's docs page. Gemini docs (2026-11-09)
    // state the image_url part shape carries every documented media kind:
    // "images, videos, audio, PDFs, and other documents all use the same
    // { type: 'image_url', image_url: { url: '...' } } structure". The
    // registry gate keeps this mapping to verified kinds only.
    body.messages = [
      {
        role: "user",
        content: media?.length
          ? [{ type: "text", text: prompt }, ...media.map((m) => ({ type: "image_url", image_url: { url: m.url } }))]
          : prompt,
      },
    ];
    if (settings?.effort !== undefined) body.reasoning_effort = settings.effort;
    if (settings?.thinking !== undefined) body.thinkingFlag = settings.thinking;
  }

  // Owner-supported ordinary controls are typed and mapped by the shared registry.
  // Omitted values stay omitted; no new token cap or provider-policy validation.
  if (settings?.wire) Object.assign(body, settings.wire);
  return { def, path, body };
}

export async function kieChatCompletion(
  modelId: string,
  prompt: string,
  media?: LlmMediaInput[],
  settings?: LlmRunSettings,
): Promise<{
  text: string;
  thoughtSummary?: string;
  functionCalls?: LlmReturnedCall[];
  usage: LlmUsage | null;
  providerCredits: number | null;
  privateEvidence?: unknown;
}> {
  const native = nativeFunctionRoute(modelId, settings);
  if (
    Array.isArray(settings?.wire?.nativeFunctionDeclarations) &&
    settings.wire.nativeFunctionDeclarations.length &&
    !native
  )
    throw new Error("No qualified native function route for this model");
  if (native) {
    if (settings?.thinking !== undefined)
      throw new Error(
        "ネイティブ関数モードでは既存の thinking（オン/オフ）設定を送信できません。thinking を未設定にするか、関数の定義を空にして通常モードを使ってください。",
      );
    const { body } = buildNativeFunctionBody(modelId, prompt, {
      declarations: settings!.wire!.nativeFunctionDeclarations as unknown[],
      googleSearch:
        Array.isArray(settings?.wire?.tools) &&
        settings.wire.tools.some((t: any) => t?.function?.name === "googleSearch"),
      includeThoughts:
        typeof settings?.wire?.include_thoughts === "boolean" ? settings.wire.include_thoughts : undefined,
      thinkingLevel: settings?.effort,
      media: media?.map((m) => ({ url: m.url, mimeType: m.mimeType ?? "" })),
    });
    const response = await fetch(native.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(llmResponseTimeoutMs()),
    });
    if (!response.ok || !response.headers.get("Content-Type")?.includes("text/event-stream")) {
      const raw = await response.json().catch(() => ({}));
      checkLlmEnvelope(response, raw);
      throw new Error("Native function stream was not returned");
    }

    let raw: any;
    try {
      raw = await readNativeFunctionSse(response);
    } catch (e) {
      if (e instanceof SseProviderEnvelope) checkLlmEnvelope(response, e.envelope);
      throw e;
    }

    try {
      const out = parseNativeFunctionResult(raw);
      return {
        text: out.text,
        functionCalls: out.functionCalls,
        usage: null,
        providerCredits: out.providerCredits,
        privateEvidence: { nativeUsage: out.nativeUsage, privateThoughtSignatures: out.privateThoughtSignatures },
      };
    } catch (e) {
      if (e instanceof NativeCompletedNonpublishable)
        throw new ProviderCompletedNonpublishable("gemini_native_" + e.reason, "", null, e.providerCredits, {
          partialText: e.partialText,
          nativeUsage: e.nativeUsage,
          privateThoughtSignatures: raw.privateThoughtSignatures ?? [],
        });
      throw e;
    }
  }

  const { def, path, body } = buildKieLlmBody(modelId, prompt, media, settings);
  const response = await fetch(`${def.baseUrl}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(llmResponseTimeoutMs()),
  });
  let data: any;
  if (def.sse === true && response.ok && response.body) {
    // Consume the documented SSE stream and assemble the same final object the
    // buffered body would have carried, so every check below (envelope, usage,
    // publishability) applies unchanged. A drop before the terminal event
    // throws SseTransportLost: outcome unknown -> recovery_required, never
    // publish, never bill, never auto-resend. The 15-minute outer budget above
    // is unchanged; the SSE module adds a 5-minute no-frame stall guard.
    try {
      data = await readKieLlmSse(response, def.shape);
    } catch (err) {
      if (err instanceof SseProviderEnvelope) checkLlmEnvelope(response, err.envelope); // classifies definite refusals vs unknown
      throw err;
    }
  } else {
    data = await response.json().catch(() => ({}));
  }

  checkLlmEnvelope(response, data);
  const cachedField = def.settlement.kind === "token-rates" ? def.settlement.cachedField : "provider-settled";
  const usage = parseLlmUsage(data?.usage, cachedField, llmUsageCeiling(def)); // null = unknown -> caller settles pending_usage

  if (def.shape === "openai-responses") {
    // No reasoning, function-call arguments or partial output is published as text.
    if (["incomplete", "failed"].includes(data?.status) && Array.isArray(data?.output)) {
      const partial = data.output
        .filter((item: any) => item?.type === "message" && item.role === "assistant")
        .flatMap((item: any) => (Array.isArray(item.content) ? item.content : []))
        .filter((part: any) => part?.type === "output_text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("");
      throw new ProviderCompletedNonpublishable("responses_" + data.status, partial, usage);
    }

    if (data?.status !== "completed" || !Array.isArray(data?.output))
      throw new Error("LLMの完了した応答を確認できませんでした");
    const texts: string[] = [];
    for (const item of data.output) {
      if (item?.type !== "message" || item.role !== "assistant") continue;
      if (item.status !== "completed") throw new Error("LLMの応答に未完了のメッセージがあります");
      if (!Array.isArray(item.content)) throw new Error("LLMの応答形式が不正です");
      for (const part of item.content)
        if (part?.type === "output_text") {
          if (typeof part.text !== "string") throw new Error("LLMの応答テキストが不正です");
          texts.push(part.text);
        }
    }

    const text = texts.join("");
    const functionCalls = returnedLlmCalls("openai-responses", data);
    if (!text.trim() && !functionCalls.length) throw new Error("LLMの応答が空でした");
    const rawCredits = data?.credits_consumed;
    const providerCredits =
      typeof rawCredits === "number" && Number.isFinite(rawCredits) && rawCredits >= 0 ? rawCredits : null;
    return { text, ...(functionCalls.length ? { functionCalls } : {}), usage, providerCredits };
  }

  if (def.shape === "claude-messages") {
    // Completed text and explicitly requested inert tool_use blocks are
    // retained separately. Truncation/refusal remains nonpublishable.
    const textBlocks = (Array.isArray(data?.content) ? data.content : [])
      .filter((block: any) => block?.type === "text")
      .map((block: any) => {
        if (typeof block.text !== "string") throw new Error("LLMの応答テキストが不正です");
        return block.text as string;
      });
    const partial = textBlocks.join("");
    // credits_consumed is a DOCUMENTED top-level field of the messages
    // response schema ("Credits consumed by the request", type number,
    // example 0.25 - docs.kie.ai/market/claude/<model>, fetched 2026-11-09).
    // Review correction: the schema declares NO required list
    // (x-apidog-orders is field ordering), so presence is not guaranteed by
    // schema. It is the provider's own rendered charge. Missing/invalid ->
    // null -> the caller settles pending_usage (never a derived guess, and
    // an explicitly reported 0 stays distinct from absent).
    const rawCredits = data?.credits_consumed;
    const providerCredits =
      typeof rawCredits === "number" && Number.isFinite(rawCredits) && rawCredits >= 0 ? rawCredits : null;
    const stopReason = data?.stop_reason;
    if (
      ["tool_use", "end_turn", "stop_sequence"].includes(String(stopReason)) &&
      Array.isArray(settings?.wire?.tools) &&
      settings.wire.tools.length
    ) {
      const functionCalls = returnedLlmCalls("claude-messages", data);
      if (functionCalls.length) return { text: partial, functionCalls, usage, providerCredits };
    }

    if (stopReason !== "end_turn" && stopReason !== "stop_sequence") {
      if (["max_tokens", "tool_use", "pause_turn", "refusal"].includes(String(stopReason)))
        throw new ProviderCompletedNonpublishable("claude_" + String(stopReason), partial, usage, providerCredits);
      throw new Error("LLMの完了した最終応答を確認できませんでした");
    }

    if (!partial.trim()) throw new Error("LLMの応答が空でした");
    return { text: partial, usage, providerCredits };
  }

  // openai-chat (chat/completions). Only a complete final answer is publishable;
  // length/tool/filter/absent terminal state is not success.
  const rawCredits = data?.credits_consumed;
  const providerCredits =
    typeof rawCredits === "number" && Number.isFinite(rawCredits) && rawCredits >= 0 ? rawCredits : null;
  const finishReason = data?.choices?.[0]?.finish_reason;
  if (finishReason !== "stop") {
    if (["length", "content_filter", "tool_calls", "function_call"].includes(finishReason))
      throw new ProviderCompletedNonpublishable(
        finishReason,
        String(data?.choices?.[0]?.message?.content ?? ""),
        usage,
        providerCredits,
      );
    throw new Error("LLMの完了した最終応答を確認できませんでした");
  }

  const text = String(data?.choices?.[0]?.message?.content ?? "");
  if (!text) throw new Error("LLMの応答が空でした");
  const thoughtSummary =
    settings?.wire?.include_thoughts === true && typeof data?.choices?.[0]?.message?.reasoning_content === "string"
      ? data.choices[0].message.reasoning_content
      : undefined;
  return { text, ...(thoughtSummary?.trim() ? { thoughtSummary } : {}), usage, providerCredits };
}

// ---- Provider output download with SSRF/DoS guards (v2 security review) ----
// Result URLs come from the provider payload. Guards (v3 review): https only,
// EVERY resolved IP must be public (full reserved/loopback/multicast/CGNAT
// ranges, v4 + v6), and the TCP connection is PINNED to a verified address via
// a custom lookup (DNS-rebind TOCTOU closed: fetch never re-resolves).
// Redirects are re-validated (max 3); hard byte cap with streaming.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import https from "node:https";

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024; // hard cap; typical outputs are MBs

function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false; // current-net, private, loopback
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false; // CGNAT
    if (p[0] === 169 && p[1] === 254) return false; // link-local / metadata
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false; // private
    if (p[0] === 192 && p[1] === 168) return false; // private
    if (p[0] === 192 && p[1] === 0 && p[2] === 2) return false; // TEST-NET-1
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return false; // TEST-NET-2 (198.51.100.0/24)
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return false; // benchmarking 198.18.0.0/15
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return false; // TEST-NET-3
    if (p[0] >= 224) return false; // multicast + reserved + broadcast
    return true;
  }

  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return false;
    if (lower.startsWith("::ffff:")) return isPublicIp(lower.slice(7)); // v4-mapped
    if (/^f[cd]/.test(lower)) return false; // ULA fc00::/7
    if (/^fe[89ab]/.test(lower)) return false; // link-local fe80::/10
    if (lower.startsWith("ff")) return false; // multicast ff00::/8
    return true;
  }

  return false;
}

type VerifiedTarget = { hostname: string; port: number; path: string; address: string };

async function verifyProviderUrl(raw: string): Promise<VerifiedTarget> {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("provider output URL is not https");
  if (url.username || url.password) throw new Error("provider output URL carries credentials");
  const hostname = url.hostname;
  let addresses: string[];
  if (isIP(hostname)) addresses = [hostname];
  else addresses = (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);
  if (!addresses.length) throw new Error("provider output host did not resolve");
  // ALL resolved addresses must be public; pick one verified address and pin it.
  for (const addr of addresses)
    if (!isPublicIp(addr)) throw new Error("provider output host resolves to a non-public address");
  const port = url.port ? Number(url.port) : 443;
  return { hostname, port, path: url.pathname + url.search, address: addresses[0] };
}

function httpsGetBuffer(
  target: VerifiedTarget,
  signal?: AbortSignal,
): Promise<{ status: number; headers: Record<string, unknown>; bytes: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error("download aborted: lease lost"));
      return;
    } // reject BEFORE the request exists: no listeners needed

    const req = https.request({
      hostname: target.hostname, // SNI + Host + TLS cert validation use the real name
      port: target.port,
      path: target.path,
      method: "GET",
      timeout: 120000,
      // Pin the DNS answer we verified: the socket dials target.address, never re-resolving.
      lookup: (_h, options, cb) => {
        // Current Node asks custom lookup for all addresses under auto-family
        // selection. Return the same single verified IP in the requested shape.
        const family = isIP(target.address) as 4 | 6;
        if ((options as { all?: boolean }).all) (cb as any)(null, [{ address: target.address, family }]);
        else cb(null, target.address, family);
      },
    });
    const onAbort = () => req.destroy(new Error("download aborted: lease lost"));
    if (signal) signal.addEventListener("abort", onAbort, { once: true }); // pre-abort already returned above
    req.on("response", (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.alloc(0) });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      const length = Number(res.headers["content-length"] ?? 0);
      if (length > MAX_OUTPUT_BYTES) {
        req.destroy(new Error("生成結果が大きすぎます"));
        return;
      }

      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_OUTPUT_BYTES) {
          req.destroy(new Error("生成結果が大きすぎます"));
          return;
        }

        chunks.push(chunk);
      });
      res.on("end", () => {
        signal?.removeEventListener("abort", onAbort);
        resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.concat(chunks) });
      });
      res.on("error", (e) => {
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      });
    });
    req.on("timeout", () => {
      signal?.removeEventListener("abort", onAbort);
      req.destroy(new Error("provider output download timed out"));
    });
    req.on("error", (e) => {
      signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    req.end();
  });
}

// Downloads a provider result URL into a Buffer with pinned-DNS redirect + size guards.
export async function downloadProviderFile(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; contentType: string }> {
  let target = await verifyProviderUrl(rawUrl);
  for (let redirects = 0; ; redirects++) {
    const { status, headers, bytes } = await httpsGetBuffer(target, signal);
    if (status >= 300 && status < 400) {
      if (redirects >= 3) throw new Error("provider output redirect limit exceeded");
      const location = headers["location"];
      if (typeof location !== "string" || !location) throw new Error("provider output redirect without location");
      target = await verifyProviderUrl(new URL(location, `https://${target.hostname}${target.path}`).toString());
      continue;
    }

    if (status < 200 || status >= 300) throw new Error(`生成結果の取得に失敗しました (${status})`);
    const contentType = String(headers["content-type"] ?? "application/octet-stream").split(";")[0];
    return { bytes, contentType };
  }
}

// Kie implementation of the GenerationProvider boundary.
export const kieProvider: GenerationProvider = {
  id: "kie",
  requestCapability: requestKieCapability,
  createTask: kieCreateTask,
  pollTask: kieTaskInfo,
  taskState: kieTaskState,
  creditsConsumed: kieCreditsConsumed,
  outputUrls: kieOutputUrls,
  downloadOutput: downloadProviderFile,
  chatCompletion: kieChatCompletion,
  llmCreditsForUsage,
  parseLlmUsage,
  llmRateSource: (modelId) => chatModel(modelId)?.provenance.owner,
  isRejection: (err) =>
    err instanceof KieRejected ||
    err instanceof CapabilityProviderRejected ||
    (err instanceof CapabilityEnvelopeError && err.disposition === "refused"),
};
