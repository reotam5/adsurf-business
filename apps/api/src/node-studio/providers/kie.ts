// Kie provider client for node runs. Same conventions as the reviewed
// image-generation.ts client: unified jobs/createTask + jobs/recordInfo,
// managed-secret key first, fail-closed environment gate.
// NO test calls are made by this module during development (paid usage is the
// owner's to trigger manually). STUDIO_RUNS_ENABLED=1 is required to start runs.

export class KieRejected extends Error {} // provider definitely refused: nothing to charge



import { providerSecret, type GenerationProvider } from "./provider.js";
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

export function kieTaskState(data: any): string { return String(data?.state ?? "").toLowerCase(); }

// Actual provider usage reported on the task. null = unknown: never treat as 0,
// never guess a bill (settlement goes pending_usage instead).
export function kieCreditsConsumed(data: any): number | null {
  const raw = data?.creditsConsumed;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function kieOutputUrls(data: any): string[] {
  const result = typeof data?.resultJson === "string" ? safeParse(data.resultJson) : data?.resultJson ?? {};
  const urls = result?.resultUrls;
  return Array.isArray(urls) ? urls.filter((u: unknown) => typeof u === "string" && u.startsWith("https://")) : [];
}

function safeParse(text: string): any { try { return JSON.parse(text); } catch { return {}; } }

// Exact owner-published per-token KIE credit rates (observed via browser 2026-11-04).
// Only models with an exact product-page rate table appear here; anything else
// settles pending_usage (never a guessed bill).
export const LLM_TOKEN_RATES: Record<string, { inputPer1M: number; cachedInputPer1M: number; outputPer1M: number; source: string }> = {
  // https://kie.ai/deepseek-v4-1-Flash: "Input 24 credits / 1M tokens, Cached Input 0.5 credits / 1M tokens,
  // Output 95 credits / 1M tokens." max_output_tokens is NOT supported by this provider model.
  "deepseek-v4-1-flash": { inputPer1M: 24, cachedInputPer1M: 0.5, outputPer1M: 95, source: "https://kie.ai/deepseek-v4-1-Flash" },
};

export type LlmUsage = { inputTokens: number; outputTokens: number; cachedInputTokens: number };

// Technical anomaly guard (security review 2026-11-04), NOT billing policy: token counts
// above the model's owner-documented 1,000,000-token context window
// (https://kie.ai/deepseek-v4-1-Flash) cannot be real usage - a 1e12 claim would otherwise
// bill ~24M KIE credits. Absurd values are quarantined as pending_usage (unbilled, flagged
// for reconcile), never clamped into a guessed amount. Override only with evidence via env.
const LLM_TOKEN_CEILING = (() => {
  const v = Number(process.env.STUDIO_LLM_TOKEN_CEILING);
  return Number.isSafeInteger(v) && v > 0 ? v : 1_000_000;
})();

// KIE credits owed for a call with known token usage, per the owner rate table.
// DERIVED amount (published rates x self-reported usage), NOT a provider-rendered
// credit total. Some Responses examples include credits_consumed; its units and
// precedence are not established here. Keep existing token-derived billing. Null when
// the model has no qualified rates. Exact integer arithmetic: rates are scaled
// to integers (x2 for the 0.5 cached rate) over 2,000,000 so no precision is lost
// to arbitrary rounding (1 cached token = 0.0000005 credits exactly).
export function llmCreditsForUsage(providerId: string, usage: LlmUsage): number | null {
  const r = LLM_TOKEN_RATES[providerId];
  if (!r) return null;
  const uncached = usage.inputTokens - usage.cachedInputTokens; // validated >="" in parseLlmUsage
  const numerator = uncached * (r.inputPer1M * 2) + usage.cachedInputTokens * (r.cachedInputPer1M * 2) + usage.outputTokens * (r.outputPer1M * 2);
  return numerator / 2_000_000;
}

// Strict usage extraction (lead API8 review): every field must be a non-negative
// integer, cached must be <= input, and anything absent or malformed (including
// null, which Number() would coerce to 0) makes the WHOLE usage unknown - the
// caller settles pending_usage rather than guessing zeros into a bill.
export function parseLlmUsage(u: any): LlmUsage | null {
  if (!u || typeof u !== "object") return null;
  const rawInput = u.prompt_tokens ?? u.input_tokens;
  const rawOutput = u.completion_tokens ?? u.output_tokens;
  // Cached count must be EXPLICITLY present (security review 2026-11-04): this model has a
  // separate cached rate, so an absent field is unknown usage - never an assumed 0, which
  // would overcharge cached tokens at the full input rate.
  const rawCached = u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens;
  const fields = [rawInput, rawOutput, rawCached];
  // Safe non-negative integers only: no coercion (Number(null)===0 accepts garbage),
  // no floats, nothing beyond 2^53-1 (a 1e9 cached claim vs 10 input is an attack, not usage).
  if (!fields.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) return null;
  const [inputTokens, outputTokens, cachedInputTokens] = fields as number[];
  if (cachedInputTokens > inputTokens) return null; // internally inconsistent: unknown, not Math.max(0)
  // Context window covers input AND output combined (security 2026-11-04): per-field checks
  // would let 2M total through a 1M documented bound.
  if (inputTokens > LLM_TOKEN_CEILING || outputTokens > LLM_TOKEN_CEILING || inputTokens + outputTokens > LLM_TOKEN_CEILING) return null; // anomaly guard: quarantine, never bill
  return { inputTokens, outputTokens, cachedInputTokens };
}

// Synchronous LLM call over Kie's OpenAI-compatible endpoint (chat-models.ts).
// Billing is token-based: the OpenAI-compatible response carries a usage object
// (chat/completions: prompt_tokens/completion_tokens + prompt_tokens_details.cached_tokens;
// responses-style: input_tokens/output_tokens + input_tokens_details.cached_tokens).
// Usage missing from the response -> null -> caller settles pending_usage.
export async function kieChatCompletion(endpoint: string, providerId: string, prompt: string, images?: string[]): Promise<{ text: string; usage: LlmUsage | null }> {
  // Only this exact model has a qualified Responses schema. Other model adapters
  // retain their existing wire format; this does not enable dormant models.
  const responses = providerId === "deepseek-v4-1-flash";
  // Image input is wired only where Kie docs declare input_image (today:
  // deepseek-v4-1-flash on the Responses endpoint). Fail closed for every
  // other adapter rather than inventing a wire format.
  if (images?.length && !responses) throw new Error("このLLMモデルは画像入力に対応していません");
  const response = await fetch(`${endpoint}/${responses ? "responses" : "chat/completions"}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify(responses
      ? {
          model: providerId, stream: false,
          // https://docs.kie.ai/market/deepseek-v4-1-flash (2026-11-08): mixed
          // input_text + input_image parts in one user message; image_url takes
          // a publicly reachable URL (signed GET URLs qualify).
          input: images?.length
            ? [{ role: "user", content: [{ type: "input_text", text: prompt }, ...images.map((image_url) => ({ type: "input_image", image_url }))] }]
            : prompt,
        }
      : { model: providerId, messages: [{ role: "user", content: prompt }] }),
    signal: AbortSignal.timeout(120000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (responses) {
    // KIE documents HTTP-200 error envelopes as well as error objects.
    // A server failure has unknown acceptance, not a definite refusal.
    const bodyCode = typeof data?.code === "number" ? data.code
      : typeof data?.code === "string" && /^\d{3}$/.test(data.code) ? Number(data.code) : undefined;
    if (response.status >= 500 || (bodyCode !== undefined && bodyCode >= 500))
      throw new Error("LLMサービスの応答を確認できませんでした");
    if (data?.code !== undefined && bodyCode === undefined)
      throw new Error("LLMサービスの応答コードが不正です");
    if (!response.ok || data?.error || (bodyCode !== undefined && bodyCode !== 200))
      throw new KieRejected(`LLM呼び出しに失敗しました: ${String(data?.error?.message ?? data?.msg ?? response.statusText).slice(0, 200)}`);
    // No reasoning, function-call arguments or partial output is published as text.
    if (data?.status !== "completed" || !Array.isArray(data?.output))
      throw new Error("LLMの完了した応答を確認できませんでした");
    const texts: string[] = [];
    for (const item of data.output) {
      if (item?.type !== "message" || item.role !== "assistant") continue;
      if (item.status !== "completed") throw new Error("LLMの応答に未完了のメッセージがあります");
      if (!Array.isArray(item.content)) throw new Error("LLMの応答形式が不正です");
      for (const part of item.content) if (part?.type === "output_text") {
        if (typeof part.text !== "string") throw new Error("LLMの応答テキストが不正です");
        texts.push(part.text);
      }
    }
    const text = texts.join("");
    if (!text.trim()) throw new Error("LLMの応答が空でした");
    return { text, usage: parseLlmUsage(data?.usage) };
  }
  if (!response.ok) throw new KieRejected(`LLM呼び出しに失敗しました: ${String(data?.error?.message ?? response.statusText).slice(0, 200)}`);
  const text = String(data?.choices?.[0]?.message?.content ?? "");
  if (!text) throw new Error("LLMの応答が空でした");
  const usage = parseLlmUsage(data?.usage); // null = unknown -> caller settles pending_usage
  return { text, usage };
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
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;                  // current-net, private, loopback
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;                  // CGNAT
    if (p[0] === 169 && p[1] === 254) return false;                               // link-local / metadata
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;                   // private
    if (p[0] === 192 && p[1] === 168) return false;                               // private
    if (p[0] === 192 && p[1] === 0 && p[2] === 2) return false;                   // TEST-NET-1
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return false;                // TEST-NET-2 (198.51.100.0/24)
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return false;               // benchmarking 198.18.0.0/15
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return false;                 // TEST-NET-3
    if (p[0] >= 224) return false;                                                // multicast + reserved + broadcast
    return true;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return false;
    if (lower.startsWith("::ffff:")) return isPublicIp(lower.slice(7));           // v4-mapped
    if (/^f[cd]/.test(lower)) return false;                                       // ULA fc00::/7
    if (/^fe[89ab]/.test(lower)) return false;                                    // link-local fe80::/10
    if (lower.startsWith("ff")) return false;                                     // multicast ff00::/8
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
  for (const addr of addresses) if (!isPublicIp(addr)) throw new Error("provider output host resolves to a non-public address");
  const port = url.port ? Number(url.port) : 443;
  return { hostname, port, path: url.pathname + url.search, address: addresses[0] };
}

function httpsGetBuffer(target: VerifiedTarget, signal?: AbortSignal): Promise<{ status: number; headers: Record<string, unknown>; bytes: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) { reject(new Error("download aborted: lease lost")); return; } // reject BEFORE the request exists: no listeners needed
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
      if (status >= 300 && status < 400) { res.resume(); resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.alloc(0) }); return; }
      const chunks: Buffer[] = [];
      let total = 0;
      const length = Number(res.headers["content-length"] ?? 0);
      if (length > MAX_OUTPUT_BYTES) { req.destroy(new Error("生成結果が大きすぎます")); return; }
      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_OUTPUT_BYTES) { req.destroy(new Error("生成結果が大きすぎます")); return; }
        chunks.push(chunk);
      });
      res.on("end", () => { signal?.removeEventListener("abort", onAbort); resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.concat(chunks) }); });
      res.on("error", (e) => { signal?.removeEventListener("abort", onAbort); reject(e); });
    });
    req.on("timeout", () => { signal?.removeEventListener("abort", onAbort); req.destroy(new Error("provider output download timed out")); });
    req.on("error", (e) => { signal?.removeEventListener("abort", onAbort); reject(e); });
    req.end();
  });
}

// Downloads a provider result URL into a Buffer with pinned-DNS redirect + size guards.
export async function downloadProviderFile(rawUrl: string, signal?: AbortSignal): Promise<{ bytes: Buffer; contentType: string }> {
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
  createTask: kieCreateTask,
  pollTask: kieTaskInfo,
  taskState: kieTaskState,
  creditsConsumed: kieCreditsConsumed,
  outputUrls: kieOutputUrls,
  downloadOutput: downloadProviderFile,
  chatCompletion: kieChatCompletion,
  llmCreditsForUsage,
  parseLlmUsage,
  llmRateSource: (providerId) => LLM_TOKEN_RATES[providerId]?.source,
  isRejection: (err) => err instanceof KieRejected,
};
