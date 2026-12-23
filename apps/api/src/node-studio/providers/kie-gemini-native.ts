// Separate explicit native function mode, not an ordinary transport migration.
// Exact separate native endpoint docs fetched 2026-11-13. Original OpenAI
// endpoint, ordinary nodes and saved configurations must remain unchanged.
import { readSseEvents, parseEventJson, maybeEnvelope, SseTransportLost, SseProviderEnvelope } from "./kie-llm-sse.js";
import { returnedLlmCalls, boundedLlmJson, type LlmReturnedCall } from "../llm-tool-results.js";
import { NATIVE_FUNCTION_ROUTES } from "../../llm-native-functions.js";
type NativeOptions = {
  declarations: unknown[];
  googleSearch?: boolean;
  includeThoughts?: boolean;
  thinkingLevel?: string;
  media?: { url: string; mimeType: string }[];
};

export function buildNativeFunctionBody(model: string, prompt: string, options: NativeOptions) {
  const route = NATIVE_FUNCTION_ROUTES[model];
  if (!route) throw new Error("No qualified separate native function route");
  if (!Array.isArray(options.declarations) || !options.declarations.length || options.declarations.length > 1000)
    throw new Error("Explicit native function declarations required");
  const parts: unknown[] = [{ text: prompt }];
  for (const media of options.media ?? []) {
    if (typeof media.url !== "string" || !media.url || typeof media.mimeType !== "string" || !media.mimeType)
      throw new Error("Native media MIME mapping missing");
    parts.push({ file_data: { mime_type: media.mimeType, file_uri: media.url } });
  }

  const tools: unknown[] = [{ functionDeclarations: boundedLlmJson(options.declarations) }];
  if (options.googleSearch === true) tools.push({ googleSearch: {} });
  const thinkingConfig: Record<string, unknown> = {};
  if (options.includeThoughts !== undefined) thinkingConfig.includeThoughts = options.includeThoughts;
  if (options.thinkingLevel !== undefined) thinkingConfig.thinkingLevel = options.thinkingLevel;
  return {
    route,
    body: {
      stream: true,
      contents: [{ role: "user", parts }],
      tools,
      ...(Object.keys(thinkingConfig).length ? { generationConfig: { thinkingConfig } } : {}),
    },
  };
}

export async function readNativeFunctionSse(response: Response, opts?: { idleMs?: number }): Promise<unknown> {
  if (!response.body) throw new SseTransportLost("No native stream body");
  const parts: unknown[] = [],
    signatures: unknown[] = [];
  let finish: unknown, usage: unknown, credits: unknown, version: unknown;
  let candidateSeen = false,
    modelRoleSeen = false;
  for await (const ev of readSseEvents(response.body, opts?.idleMs ?? 300000)) {
    if (ev.data.trim() === "[DONE]") {
      if (!candidateSeen || !modelRoleSeen || typeof finish !== "string")
        throw new SseTransportLost("Native [DONE] without terminal candidate");
      return {
        candidates: [{ content: { role: "model", parts }, finishReason: finish }],
        usageMetadata: usage,
        ...(credits !== undefined ? { credits_consumed: credits } : {}),
        ...(version !== undefined ? { modelVersion: version } : {}),
        ...(signatures.length ? { privateThoughtSignatures: signatures } : {}),
      };
    }

    const obj = parseEventJson(ev.data);
    if (obj?.code !== undefined && !["200", 200].includes(obj.code)) throw new SseProviderEnvelope(obj);
    maybeEnvelope(obj);
    credits = undefined;
    if (obj.candidates !== undefined) {
      if (!Array.isArray(obj.candidates) || obj.candidates.length > 1)
        throw new SseTransportLost("Ambiguous native candidates");
      for (const candidate of obj.candidates) {
        candidateSeen = true;
        if (candidate?.index !== undefined && candidate.index !== 0)
          throw new SseTransportLost("Unexpected native candidate index");
        if (candidate?.content?.parts !== undefined) {
          if (candidate.content.role !== undefined) {
            if (candidate.content.role !== "model") throw new SseTransportLost("Wrong native output role");
            modelRoleSeen = true;
          }

          if (finish !== undefined) throw new SseTransportLost("Native content after terminal candidate");
          if (!Array.isArray(candidate.content.parts)) throw new SseTransportLost("Invalid native content parts");
          for (const part of candidate.content.parts) {
            if (!part || typeof part !== "object" || Array.isArray(part))
              throw new SseTransportLost("Invalid native part");
            parts.push(part);
            if (part.thoughtSignature !== undefined) signatures.push(part.thoughtSignature);
          }
        }

        if (candidate.finishReason !== undefined) {
          if (typeof candidate.finishReason !== "string" || finish !== undefined)
            throw new SseTransportLost("Conflicting native finish reason");
          finish = candidate.finishReason;
        }
      }
    }

    if (obj.usageMetadata !== undefined) {
      if (!obj.usageMetadata || typeof obj.usageMetadata !== "object" || Array.isArray(obj.usageMetadata))
        throw new SseTransportLost("Malformed native usage envelope");
      usage = obj.usageMetadata;
    }

    if (obj.credits_consumed !== undefined) credits = obj.credits_consumed;
    if (obj.modelVersion !== undefined) version = obj.modelVersion;
  }

  throw new SseTransportLost("Native stream ended before [DONE]");
}

export class NativeCompletedNonpublishable extends Error {
  constructor(
    public reason: string,
    public partialText: string,
    public providerCredits: number | null,
    public nativeUsage: unknown,
  ) {
    super("Native completed nonpublishable: " + reason);
  }
}

export function parseNativeFunctionResult(raw: any): {
  text: string;
  functionCalls: LlmReturnedCall[];
  providerCredits: number | null;
  nativeUsage: unknown;
  usage: null;
  privateThoughtSignatures: unknown;
} {
  // Existing integration must classify HTTP/body envelopes before calling.
  const candidates = raw?.candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) throw new Error("Ambiguous native candidate");
  if (typeof candidates[0]?.finishReason !== "string" || !candidates[0].finishReason)
    throw new Error("Missing native terminal reason");
  if (candidates[0]?.finishReason !== "STOP") {
    const c = raw.credits_consumed,
      credit = typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : null;
    const partial = Array.isArray(candidates[0]?.content?.parts)
      ? candidates[0].content.parts
          .filter((p: any) => typeof p?.text === "string")
          .map((p: any) => p.text)
          .join("")
      : "";
    throw new NativeCompletedNonpublishable(
      String(candidates[0]?.finishReason),
      partial,
      credit,
      raw.usageMetadata ?? null,
    );
  }

  if (candidates[0]?.content?.role !== "model" || !Array.isArray(candidates[0]?.content?.parts))
    throw new Error("Malformed native candidate content");
  let text = "";
  for (const part of candidates[0].content.parts) {
    if (part.text !== undefined) {
      if (typeof part.text !== "string") throw new Error("Invalid native text");
      text += part.text;
    }
  }

  const functionCalls = returnedLlmCalls("gemini-native", raw);
  if (!text.trim() && !functionCalls.length) throw new Error("Empty completed native output");
  const c = raw.credits_consumed;
  const providerCredits = typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : null;
  // Token fields are retained verbatim, never guessed into OpenAI usage. Only
  // provider credits can settle this function mode; missing total is pending.
  return {
    text,
    functionCalls,
    providerCredits,
    nativeUsage: raw.usageMetadata ?? null,
    usage: null,
    privateThoughtSignatures: raw.privateThoughtSignatures ?? [],
  };
}
