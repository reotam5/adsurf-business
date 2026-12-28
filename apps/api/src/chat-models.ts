import { boundedLlmJson } from "./node-studio/llm-tool-results.js";
import { LLM_ORDINARY_CONTROLS, CLAUDE_FUNCTION_MODELS } from "./llm-ordinary-controls.js";
// Kie chat model registry for LLM nodes (extended 2026-11-09).
// One declarative entry per model: the provider adapter, catalog mapping and
// capabilities all derive from these fields - no model gets its own code path.
//
// GROUNDING: every field comes from the model's docs.kie.ai page and the
// kie.ai owner/market pages, all fetched 2026-11-09 (see per-entry
// provenance). Model strings, base paths, request/response shapes, settings
// enums and rates are quoted from those pages, never inferred.
//
// BILLING QUALIFICATION (owner rule, main 2026-11-09): a model is executable
// ONLY when its exact charge is recoverable from the provider response.
//  - "token-rates": the owner-stated rate card covers EVERY usage component
//    the response can report. A listed cached rate requires the cached field
//    in the response schema (cachedField "required": strict parse; absent or
//    malformed -> usage unknown -> pending_usage, never an assumed zero).
//    cachedField "on-hit" (kimi only): the docs state the input breakdown
//    object is "Returned when a cache hit occurs", so its ABSENCE is the
//    documented no-hit case (cached = 0 by explicit source semantics, not an
//    assumption); a present breakdown with a missing/invalid cached_tokens
//    is still unknown usage -> pending_usage.
//    When the owner states only input/output rates (cachedField "unbilled"),
//    ALL input tokens bill at the input rate by the owner-stated rule; any
//    cached-token detail in the response is ignored for billing.
//  - "provider-credits": the response schema documents a top-level
//    credits_consumed field (type number, "Credits consumed by the request")
//    - the provider's own rendered charge, which internally covers cache
//    reads and writes. Review correction 2026-11-09: the schema lists it as
//    a property (x-apidog-orders is field ORDERING, not a required list);
//    the response schema declares NO required fields. Settlement stays
//    fail-closed: missing/invalid credits_consumed -> null -> pending_usage,
//    never a derived guess. Token usage is still parsed strictly and
//    recorded for review.
// Models whose responses cannot support exact verified accounting are NOT
// listed here: they stay out of the picker and fail closed. See
// CHAT_MODELS_UNQUALIFIED below for the evidence record.
//
// Built-in Google Search is exposed for the five original Gemini endpoints.
// Tool-enabled completion settles only from provider credits_consumed; an
// absent/invalid total remains pending_usage, never token-derived. GPT5.2
// search lacks a qualified deducted-total contract; Kimi ignores built-ins.

export type LlmApiShape = "openai-chat" | "openai-responses" | "claude-messages";

// Media input kinds a chat model accepts, verified on the model's own
// docs.kie.ai page. A kind appears here ONLY when that exact endpoint
// documents it; "document" covers PDF only (the documented document type).
// User direction 2026-11-09: create an input socket for every media format
// the model supports - and never expose a socket the model does not support.
export type LlmMediaInputKind = "image" | "video" | "audio" | "document";

// Reasoning/thinking control, exactly as documented per family:
//  - "reasoning.effort": responses-shape body field reasoning: { effort }
//  - "reasoning_effort": chat/completions body field
//  - "thinkingFlag": claude-messages boolean body field
export type LlmEffort =
  { field: "reasoning.effort" | "reasoning_effort"; values: readonly string[] } | { field: "thinkingFlag" };

export type LlmSettlement =
  | {
      kind: "token-rates";
      inputPer1M: number;
      outputPer1M: number;
      cachedInputPer1M?: number;
      cachedField: "required" | "unbilled" | "on-hit";
      // Owner-stated end of a promotional rate's validity (ISO instant).
      // After it, deriving charges from these rates is stale-rate billing:
      // llmCreditsForUsage refuses (null -> pending_usage) and dispatch is
      // rejected. Only set when the owner page states the expiry verbatim.
      ratesValidUntil?: string;
      // Owner-grounded rate card that REPLACES the promotional card once its
      // own validFrom instant passes (ISO). When set, a model with an ended
      // promo window keeps deriving charges from THIS card instead of going
      // stale. llmActiveTokenRates selects the card by wall clock at
      // dispatch/settle time; a malformed validFrom fails closed.
      postPromoRates?: { inputPer1M: number; outputPer1M: number; cachedInputPer1M?: number; validFrom: string };
    }
  | { kind: "provider-credits" };

export type ChatModelDef = {
  id: string; // public id (existing saved ids are byte-identical)
  providerId: string; // model string sent to the provider (modelInBody), or the path segment (gemini)
  label: string;
  maker: string; // company that made the model (picker grouping)
  shape: LlmApiShape;
  baseUrl: string; // request base; path appended per shape
  modelInBody: boolean; // gemini carries the model in the base path instead
  mediaInputs: readonly LlmMediaInputKind[]; // verified media inputs on this exact endpoint, ordered as shown on the node
  effort?: LlmEffort;
  // Owner-documented context window used ONLY as a technical anomaly guard
  // (quarantine absurd self-reported usage), never as billing policy.
  contextTokens?: number;
  settlement: LlmSettlement;
  // SSE streaming verified on the model's own docs page (frame format,
  // terminal events, usage location). Absent = buffered call (previous
  // behavior). Qualification rule: set only after rcv-proof passes the SSE
  // mock >120s and mid-stream kill cases for this exact endpoint.
  sse?: true;
  provenance: { docs: string; owner: string; fetched: string };
};

const KIE = "https://api.kie.ai";

export const CHAT_MODELS: readonly ChatModelDef[] = [
  {
    id: "deepseek-v4-1-flash",
    providerId: "deepseek-v4-1-flash",
    label: "DeepSeek V4.1 Flash",
    maker: "DeepSeek",
    shape: "openai-responses",
    baseUrl: `${KIE}/openai/v1`,
    modelInBody: true,
    mediaInputs: ["image"], // docs: mixed input_text + input_image parts in one user message
    effort: { field: "reasoning.effort", values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] },
    contextTokens: 1_000_000,
    // docs (re-verified 2026-11-10): stream DEFAULTS true; terminal
    // response.completed carries data.response.output + data.response.usage
    // (input_tokens/output_tokens/input_tokens_details.cached_tokens) and
    // credits_consumed; failures terminate as response.failed / .incomplete.
    sse: true,
    settlement: {
      kind: "token-rates",
      inputPer1M: 24,
      cachedInputPer1M: 0.5,
      outputPer1M: 95,
      cachedField: "required",
    },
    provenance: {
      docs: "https://docs.kie.ai/market/deepseek-v4-1-flash",
      owner: "https://kie.ai/deepseek-v4-1-Flash",
      fetched: "2026-11-09",
    },
  },
  {
    id: "kimi-k3",
    providerId: "kimi-k3",
    label: "Kimi K3",
    maker: "Moonshot",
    shape: "openai-responses",
    baseUrl: `${KIE}/openai/v1`,
    modelInBody: true,
    mediaInputs: ["image"], // docs: input_image parts (public URL or data: URL), user messages only
    effort: { field: "reasoning.effort", values: ["low", "medium", "high"] },
    contextTokens: 1_048_576,
    // docs (kimi-k3, fetched 2026-11-09): input_tokens_details is
    // "Returned when a cache hit occurs." -> absent means no hit (cached 0).
    settlement: {
      kind: "token-rates",
      inputPer1M: 480,
      cachedInputPer1M: 48,
      outputPer1M: 2400,
      cachedField: "on-hit",
    },
    provenance: {
      docs: "https://docs.kie.ai/market/kimi/kimi-k3",
      owner: "https://kie.ai/kimi-k3",
      fetched: "2026-11-09",
    },
  },
  {
    id: "kimi-k3-1-pro",
    providerId: "kimi-k3-1-pro",
    label: "Kimi K3.1 Pro",
    maker: "Moonshot",
    shape: "openai-responses",
    baseUrl: `${KIE}/openai/v1`,
    modelInBody: true,
    mediaInputs: ["image"],
    effort: { field: "reasoning.effort", values: ["low", "medium", "high"] },
    contextTokens: 1_048_576,
    // docs (kimi-k3-1-pro, fetched 2026-11-09): same "Returned when a cache
    // hit occurs." wording as kimi-k3.
    settlement: { kind: "token-rates", inputPer1M: 160, cachedInputPer1M: 16, outputPer1M: 800, cachedField: "on-hit" },
    provenance: {
      docs: "https://docs.kie.ai/market/kimi/kimi-k3-1-pro",
      owner: "https://kie.ai/kimi-k3-1-pro",
      fetched: "2026-11-09",
    },
  },
  {
    id: "gpt-5-2",
    providerId: "gpt-5-2",
    label: "GPT-5.2",
    maker: "OpenAI",
    shape: "openai-chat",
    baseUrl: `${KIE}/gpt-5-2/v1`,
    modelInBody: true,
    mediaInputs: ["image"], // docs + owner page: "text and image inputs" via image_url parts
    effort: { field: "reasoning_effort", values: ["low", "high"] }, // docs default "high" (omitted = provider default)
    settlement: { kind: "token-rates", inputPer1M: 87.5, outputPer1M: 700, cachedField: "unbilled" },
    provenance: {
      docs: "https://docs.kie.ai/market/chat/gpt-5-2",
      owner: "https://kie.ai/gpt-5-2",
      fetched: "2026-11-09",
    },
  },
  // Gemini openai-compatible variants: the model is carried in the base path
  // (/gemini-<id>/v1/chat/completions); the request body has NO model field.
  {
    id: "gemini-3-pro",
    providerId: "gemini-3-pro",
    label: "Gemini 3 Pro",
    maker: "Google",
    shape: "openai-chat",
    baseUrl: `${KIE}/gemini-3-pro/v1`,
    modelInBody: false,
    // docs (gemini-3-pro, fetched 2026-11-09): "Multimodal - Text, image,
    // video, audio and PDF input"; the page states every file type uses the
    // same part shape: "images, videos, audio, PDFs, and other documents all
    // use the same { type: 'image_url', image_url: { url: '...' } }
    // structure". No per-format limits (codecs, bytes, duration, count) are
    // documented, so none are enforced at the provider boundary; the app
    // upload pipeline's own caps/probes still apply. Media cost is tokenized
    // input, settled from the response usage like any other input - media is
    // never assumed free. Grounded on the gemini docs page itself, not
    // another family.
    mediaInputs: ["image", "video", "audio", "document"],
    effort: { field: "reasoning_effort", values: ["low", "high"] }, // docs default "high"
    settlement: { kind: "token-rates", inputPer1M: 100, outputPer1M: 700, cachedField: "unbilled" },
    provenance: {
      docs: "https://docs.kie.ai/market/gemini/gemini-3-pro",
      owner: "https://kie.ai/gemini-3-pro",
      fetched: "2026-11-09",
    },
  },
  {
    id: "gemini-3-1-pro",
    providerId: "gemini-3.1-pro",
    label: "Gemini 3.1 Pro",
    maker: "Google",
    shape: "openai-chat",
    baseUrl: `${KIE}/gemini-3.1-pro/v1`,
    modelInBody: false,
    mediaInputs: ["image", "video", "audio", "document"], // docs: same "Text, image, video, audio and PDF input" multimodal card + shared image_url part shape
    effort: { field: "reasoning_effort", values: ["low", "high"] },
    settlement: { kind: "token-rates", inputPer1M: 100, outputPer1M: 700, cachedField: "unbilled" },
    provenance: {
      docs: "https://docs.kie.ai/market/gemini/gemini-3-1-pro",
      owner: "https://kie.ai/gemini-3-1-pro",
      fetched: "2026-11-09",
    },
  },
  {
    id: "gemini-3-6-flash",
    providerId: "gemini-3-6-flash-openai",
    label: "Gemini 3.6 Flash",
    maker: "Google",
    shape: "openai-chat",
    baseUrl: `${KIE}/gemini-3-6-flash-openai/v1`,
    modelInBody: false,
    mediaInputs: ["image", "video", "audio", "document"], // docs: same multimodal card + shared image_url part shape
    effort: { field: "reasoning_effort", values: ["low", "high"] },
    // Owner page (fetched 2026-11-09; re-verified 2026-12-28): "Limited-Time
    // Offer: 50% OFF until Dec 31, 2026 at 06:00 UTC (prices shown are
    // discounted)." The promo card gates at that instant.
    // Post-promo card (2026-12-28): the owner page states the shown 45/225
    // credits are "50% OFF", so the undiscounted owner price is 90/450
    // credits per 1M ($0.45/$2.25 at the page's $0.005/credit equivalence).
    // That is also 60% of the same page's official-rate comparison
    // ($0.75/$3.75, "70% below official pricing"), the 40%-below-official
    // ratio Kie shows on its other Gemini chat rows, so both owner
    // statements agree. Kie publishes no literal post-promo number; this
    // card DERIVES from those two owner quotes and is re-verified against
    // the owner page before the gate fires. cachedField stays "unbilled":
    // the owner card states input/output rates only, so all input bills at
    // the input rate.
    settlement: {
      kind: "token-rates",
      inputPer1M: 45,
      outputPer1M: 225,
      cachedField: "unbilled",
      ratesValidUntil: "2026-12-31T06:00:00Z",
      postPromoRates: { inputPer1M: 90, outputPer1M: 450, validFrom: "2026-12-31T06:00:00Z" },
    },
    provenance: {
      docs: "https://docs.kie.ai/market/gemini/gemini-3-6-flash-openai",
      owner: "https://kie.ai/gemini-3-6-flash",
      fetched: "2026-11-09",
    },
  },
  {
    id: "gemini-3-8-flash",
    providerId: "gemini-3-8-flash-openai",
    label: "Gemini 3.8 Flash",
    maker: "Google",
    shape: "openai-chat",
    baseUrl: `${KIE}/gemini-3-8-flash-openai/v1`,
    modelInBody: false,
    mediaInputs: ["image", "video", "audio", "document"], // docs: same multimodal card + shared image_url part shape
    effort: { field: "reasoning_effort", values: ["low", "high"] },
    // Rates from the kie.ai/market/gemini table ($0.225/$1.125 per 1M,
    // fetched 2026-11-09). The 3.8 owner page states NO expiry (unlike the
    // argon/3.6 limited-time cards), so no ratesValidUntil is set; if the
    // owner later dates the discount, add it here.
    settlement: { kind: "token-rates", inputPer1M: 45, outputPer1M: 225, cachedField: "unbilled" },
    provenance: {
      docs: "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai",
      owner: "https://kie.ai/gemini-3-8-flash",
      fetched: "2026-11-09",
    },
  },
  {
    id: "gemini-4-argon",
    providerId: "gemini-4-argon-openai",
    label: "Gemini 4 Argon",
    maker: "Google",
    shape: "openai-chat",
    baseUrl: `${KIE}/gemini-4-argon-openai/v1`,
    modelInBody: false,
    mediaInputs: ["image", "video", "audio", "document"], // docs: same multimodal card + shared image_url part shape
    effort: { field: "reasoning_effort", values: ["low", "high"] },
    // Owner page (fetched 2026-11-09; re-verified 2026-12-28): "Limited-Time
    // Offer: these prices follow Google's promotional pricing and are valid
    // until Nov 30, 2026." The validity gate that used to cut over at the
    // end of that window is REMOVED (user decision 2026-12-28, relayed by
    // main). Kie is the seller we buy from and its page still lists 160/800
    // credits ($0.80/$4.00) a month after the stated end with no post-promo
    // price published, so 160/800 is what we actually pay and therefore
    // what we bill. Google's own list price stepping to $4.00/$20.00 on
    // Dec 1 (aistudio.google.com/docs/pricing, fetched 2026-11-27) is not a
    // cost change to us and must not turn into a customer price increase.
    // If Kie later publishes a new Argon rate, it lands here as a dated
    // card - never as a derived one.
    settlement: {
      kind: "token-rates",
      inputPer1M: 160,
      outputPer1M: 800,
      cachedField: "unbilled",
    },
    provenance: {
      docs: "https://docs.kie.ai/market/gemini/gemini-4-argon-openai",
      owner: "https://kie.ai/gemini-4-argon",
      fetched: "2026-11-09",
    },
  },
  // Claude messages shape: POST /claude/v1/messages. The response schema
  // documents top-level credits_consumed (type number, "Credits consumed by
  // the request") - the provider's own rendered charge, covering cache
  // reads/writes internally - so billing settles from it when present; the
  // schema declares NO required list (x-apidog-orders is field ordering), so
  // absent/invalid credits_consumed -> pending_usage, never derived. The
  // owner cards' input/output rates (kie.ai/pricing market table) cannot map
  // to the 4-field usage object verifiably and are reference-only here.
  ...(
    [
      ["claude-fable-5", "Claude Fable 5"],
      ["claude-haiku-4-5", "Claude Haiku 4.5"],
      ["claude-haiku-5-5", "Claude Haiku 5.5"],
      ["claude-opus-4-5", "Claude Opus 4.5"],
      ["claude-opus-4-6", "Claude Opus 4.6"],
      ["claude-opus-4-7", "Claude Opus 4.7"],
      ["claude-opus-4-8", "Claude Opus 4.8"],
      ["claude-opus-5", "Claude Opus 5"],
      ["claude-opus-5-5", "Claude Opus 5.5"],
      ["claude-sonnet-4-5", "Claude Sonnet 4.5"],
      ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
      ["claude-sonnet-5", "Claude Sonnet 5"],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
    ] as const
  ).map(([id, label]): ChatModelDef => ({
    id,
    providerId: id,
    label,
    maker: "Anthropic",
    shape: "claude-messages",
    baseUrl: `${KIE}/claude/v1`,
    modelInBody: true,
    ...(CLAUDE_FUNCTION_MODELS.includes(id) ? { sse: true as const } : {}), // exact per-model owner pages rechecked 2026-11-13
    // Review correction 2026-11-09: the claude docs pages
    // (docs.kie.ai/market/claude/*, fetched 2026-11-09) document NO media
    // input - message content is string or generic structured blocks, with
    // no image/document/video/audio block type shown. The earlier image_url
    // claim was copied from Gemini wording and is removed; never assume a
    // provider 400 is free. No media sockets are exposed for these models.
    mediaInputs: [],
    effort: { field: "thinkingFlag" },
    settlement: { kind: "provider-credits" },
    provenance: {
      docs: `https://docs.kie.ai/market/claude/${id}`,
      owner: `https://kie.ai/${id}`,
      fetched: "2026-11-09",
    },
  })),
];

// Models documented by the provider whose exact charge is NOT recoverable from
// the provider response today. Never offered, never executable; the evidence
// stays here for independent review. Saved rows keep their stored config and
// never consult this list (same contract as retired image models).
export const CHAT_MODELS_UNQUALIFIED: readonly { id: string; label: string; reason: string; evidence: string[] }[] = [
  // Cache Writes rates are published, but the Responses usage object has no
  // cache-write field: the final charge cannot be reconstructed from the
  // response. (Owner pages state "Pricing for input, cached input, cache
  // writes and output tokens".)
  {
    id: "gpt-5-5",
    label: "GPT-5.5",
    reason: "cache-writes rate published but no usage field reports cache-write tokens; exact accounting impossible",
    evidence: ["https://docs.kie.ai/market/chat/gpt-5-5", "https://kie.ai/gpt-5-5", "https://kie.ai/pricing"],
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    reason: "cache-writes rate published (7.5/1M) but no usage field reports cache-write tokens",
    evidence: [
      "https://docs.kie.ai/market/codex/gpt-6-luna",
      "https://kie.ai/gpt-6-sol-and-luna",
      "https://kie.ai/pricing",
    ],
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    reason: "cache-writes rate published (150/1M) but no usage field reports cache-write tokens",
    evidence: ["https://docs.kie.ai/market/codex/gpt-6-1-sol", "https://kie.ai/gpt-6-1-sol", "https://kie.ai/pricing"],
  },
  {
    id: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    reason: "cache-writes rate published (75/1M) but no usage field reports cache-write tokens",
    evidence: [
      "https://docs.kie.ai/market/codex/gpt-6-1-terra",
      "https://kie.ai/gpt-6-1-terra",
      "https://kie.ai/pricing",
    ],
  },
  // Cached rates are published, but the grok Responses usage object reports
  // only input/output/total tokens - no cached split. Billing all input at
  // the full rate would silently assume zero cached tokens.
  {
    id: "grok-4-5",
    label: "Grok 4.5",
    reason: "cached rate published (24/1M) but usage has no cached-token field",
    evidence: ["https://docs.kie.ai/market/grok/grok-4-5", "https://kie.ai/grok-4-5", "https://kie.ai/market/grok"],
  },
  {
    id: "grok-4-6",
    label: "Grok 4.6",
    reason: "cached rate published (40/1M) but usage has no cached-token field",
    evidence: ["https://docs.kie.ai/market/grok/grok-4-6", "https://kie.ai/grok-4-6", "https://kie.ai/market/grok"],
  },
  {
    id: "grok-4-7",
    label: "Grok 4.7",
    reason: "cached rate published (40/1M) but usage has no cached-token field",
    evidence: ["https://docs.kie.ai/market/grok/grok-4-7", "https://kie.ai/grok-4-7", "https://kie.ai/market/grok"],
  },
  // Rates themselves unverified: family card conflicts with market rows, or no
  // pricing card exists at all.
  {
    id: "gpt-5-6-luna",
    label: "GPT-5.6 Luna",
    reason: "family card (280/28/1680) conflicts with market rows ($0.56/$3.36)",
    evidence: [
      "https://docs.kie.ai/market/chat/gpt-5-6-luna",
      "https://kie.ai/gpt-5-6",
      "https://kie.ai/market/openai",
    ],
  },
  {
    id: "gpt-5-6-sol",
    label: "GPT-5.6 Sol",
    reason: "family card (280/28/1680) conflicts with market rows ($0.56/$3.36)",
    evidence: ["https://docs.kie.ai/market/chat/gpt-5-6-sol", "https://kie.ai/gpt-5-6", "https://kie.ai/market/openai"],
  },
  {
    id: "gpt-5-6-terra",
    label: "GPT-5.6 Terra",
    reason: "family card (280/28/1680) conflicts with market rows ($0.56/$3.36)",
    evidence: [
      "https://docs.kie.ai/market/chat/gpt-5-6-terra",
      "https://kie.ai/gpt-5-6",
      "https://kie.ai/market/openai",
    ],
  },
  {
    id: "gpt-6-sol",
    label: "GPT-6 Sol",
    reason: "combined owner page shows only Luna's pricing card; no Sol rates",
    evidence: ["https://docs.kie.ai/market/codex/gpt-6-sol", "https://kie.ai/gpt-6-sol-and-luna"],
  },
  {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    reason: "no pricing card on owner page; market row unconfirmed",
    evidence: ["https://docs.kie.ai/market/codex/gpt-6-astra", "https://kie.ai/gpt-6-astra"],
  },
  // Discontinued upstream: owner pages redirect to newer models and the models
  // are absent from the market tables.
  {
    id: "gemini-2-5-pro",
    label: "Gemini 2.5 Pro",
    reason: "owner page redirects to Gemini 4 Argon; absent from market table",
    evidence: ["https://kie.ai/gemini-2-5-pro", "https://kie.ai/market/google"],
  },
  {
    id: "gemini-3-5-flash",
    label: "Gemini 3.5 Flash",
    reason: "owner page redirects to 3.6 Flash; docs page points at 3.6/3.8",
    evidence: ["https://docs.kie.ai/market/gemini/gemini-3-5-flash-openai", "https://kie.ai/market/google"],
  },
  {
    id: "gemini-3-7-flash",
    label: "Gemini 3.7 Flash",
    reason: "owner page redirects to 3.8 Flash; absent from market table",
    evidence: ["https://docs.kie.ai/market/gemini/gemini-3-7-flash-openai", "https://kie.ai/market/google"],
  },
  {
    id: "grok-4-3",
    label: "Grok 4.3",
    reason: "owner page redirects to Grok 4.7; absent from market table",
    evidence: ["https://docs.kie.ai/market/grok/grok-4-3", "https://kie.ai/market/grok"],
  },
  // Marketed but undocumented: kie.ai market copy advertises "14 models"
  // including Claude Fable 5.1, which has no docs page (docs lag).
  {
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    reason: "marketed on kie.ai but no docs page; wire contract unverifiable",
    evidence: ["https://kie.ai/market/anthropic"],
  },
];

export function chatModel(id: string) {
  return CHAT_MODELS.find((m) => m.id === id);
}

// Per-model estimate source shown with the usage-based rate card.
export function llmEstimateSource(def: ChatModelDef): string {
  return def.provenance.owner;
}

// Promotional-rate validity (review 2026-11-09): a token-rates model whose
// owner-stated validity window has ended must stop producing charges from
// the stale rate. The picker/catalog filter uses this at boot; dispatch and
// llmCreditsForUsage re-check it at run/settle time, so a stale rate can
// never become an executable charge even on a long-running process.
// Post-promotion cards (2026-11-27, carried into the 2026-12-28 recheck):
// when the registry carries the owner-grounded replacement card,
// llmActiveTokenRates selects it once its validFrom passes and the model
// stays executable on the NEW rates; without one, an ended window still
// fails closed exactly as before.
export type LlmActiveTokenRates = { inputPer1M: number; outputPer1M: number; cachedInputPer1M?: number };
export function llmActiveTokenRates(def: ChatModelDef, now: Date = new Date()): LlmActiveTokenRates | null {
  if (def.settlement.kind !== "token-rates") return null;
  const s = def.settlement;
  const post = s.postPromoRates;
  if (post) {
    const from = Date.parse(post.validFrom);
    if (!Number.isFinite(from)) return null; // malformed metadata fails closed
    if (now.getTime() >= from) return post;
  }
  const until = s.ratesValidUntil;
  if (!until) return s;
  const t = Date.parse(until);
  if (!Number.isFinite(t)) return null; // malformed metadata fails closed
  return now.getTime() < t ? s : null;
}

export function llmRatesCurrent(def: ChatModelDef, now: Date = new Date()): boolean {
  if (def.settlement.kind !== "token-rates") return true;
  return llmActiveTokenRates(def, now) !== null;
}

// Pre-existing standalone chat surface (chat.ts / chat-workflow.ts): an
// UNBILLED surface speaking the OpenAI Responses shape through the AI SDK.
// Its model list is decoupled from node billing qualification (review
// 2026-11-09): the baseline codex-family choices below were already working
// on this surface before the node registry existed, and hiding them because
// node-side billing is unqualified would silently remove a working feature.
// They are NOT in CHAT_MODELS: never node-executable, never billed.
// LIVE-CONTRACT GAP (flagged to main): their contract is carried from the
// baseline working state; no fresh doc page pins these exact codex model
// strings, and no paid probe was run.
export type ChatSurfaceModel = { id: string; providerId: string; label: string; baseUrl: string };

const CHAT_SURFACE_BASELINE: readonly ChatSurfaceModel[] = [
  {
    id: "deepseek-v4-1-flash",
    providerId: "deepseek-v4-1-flash",
    label: "DeepSeek V4.1 Flash",
    baseUrl: `${KIE}/openai/v1`,
  },
  { id: "gpt-6.1-terra", providerId: "gpt-6-1-terra", label: "GPT-6.1 Terra", baseUrl: `${KIE}/codex/v1` },
  { id: "gpt-6.1-sol", providerId: "gpt-6-1-sol", label: "GPT-6.1 Sol", baseUrl: `${KIE}/codex/v1` },
  { id: "gpt-6-sol", providerId: "gpt-6-sol", label: "GPT-6 Sol", baseUrl: `${KIE}/codex/v1` },
  { id: "gpt-6-luna", providerId: "gpt-6-luna", label: "GPT-6 Luna", baseUrl: `${KIE}/codex/v1` },
];

// Newly qualified Responses-shape registry models join the surface; baseline
// entries win on id collision (identical endpoint/label contract anyway).
export const CHAT_SURFACE_MODELS: readonly ChatSurfaceModel[] = [
  ...CHAT_SURFACE_BASELINE,
  ...CHAT_MODELS.filter((m) => m.shape === "openai-responses" && !CHAT_SURFACE_BASELINE.some((b) => b.id === m.id)).map(
    (m) => ({ id: m.id, providerId: m.providerId, label: m.label, baseUrl: m.baseUrl }),
  ),
];

export function chatSurfaceModel(id: string): ChatSurfaceModel | undefined {
  return CHAT_SURFACE_MODELS.find((m) => m.id === id);
}

// LLM parameter mapping shared by quote and run: unknown keys are rejected
// (never silently dropped), but model-specific policy (which effort levels or
// thinking modes a model accepts) is NOT checked here - the provider answers
// with its own error. Returns the requested execution settings unchanged in
// shape; quote and run can never disagree.
export type LlmRunSettings = { effort?: string; thinking?: boolean; wire?: Record<string, unknown> };

export const llmUsesTools = (settings?: LlmRunSettings) =>
  (Array.isArray(settings?.wire?.tools) && settings.wire.tools.length > 0) ||
  (Array.isArray(settings?.wire?.nativeFunctionDeclarations) && settings.wire.nativeFunctionDeclarations.length > 0);

export function llmOrdinaryControls(id: string) {
  return LLM_ORDINARY_CONTROLS[id] ?? [];
}

const LLM_PARAMETER_KEYS = new Set(["reasoningEffort", "thinking"]);
// Editor-only per-node bank of settings saved for models the node was switched away from
// (web model-configuration-bank.ts). It is never an LLM setting: ignore it here, never reject or send it.
const LLM_UI_ONLY_KEYS = new Set(["modelConfigurations"]);

export function validateLlmParameters(modelId: string, parameters: Record<string, unknown>): LlmRunSettings {
  const def = chatModel(modelId);
  if (!def) throw new Error("未対応のLLMモデルです。");
  for (const key of Object.keys(parameters)) {
    if (LLM_UI_ONLY_KEYS.has(key)) continue;
    if (!LLM_PARAMETER_KEYS.has(key) && !llmOrdinaryControls(modelId).some((c) => c.key === key))
      throw new Error(`未対応の設定です: ${key}`);
  }

  const out: LlmRunSettings = {};
  const effort = parameters.reasoningEffort;
  if (effort !== undefined) {
    if (typeof effort !== "string") throw new Error("思考レベルは文字列で指定してください。");
    out.effort = effort;
  }

  const thinking = parameters.thinking;
  if (thinking !== undefined) {
    if (typeof thinking !== "boolean") throw new Error("思考設定はオン/オフで指定してください。");
    out.thinking = thinking;
  }

  const wire: Record<string, unknown> = {};
  for (const c of llmOrdinaryControls(modelId)) {
    let value = parameters[c.key];
    if (value === undefined || value === "") continue;
    if (c.type === "json") {
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        } catch {
          throw new Error(c.label + "のJSONを確認してください。");
        }
      }

      if (c.jsonRoot === "array") {
        if (!Array.isArray(value)) throw new Error(c.label + "はJSON配列で指定してください。");
      } else if (c.jsonRoot !== "any" && (!value || typeof value !== "object" || Array.isArray(value)))
        throw new Error(c.label + "はJSONオブジェクトで指定してください。");
    } else if (typeof value !== c.type || (c.type === "number" && !Number.isFinite(value)))
      throw new Error(c.label + "の型を確認してください。");

    if (c.key === "nativeFunctionDeclarations" && Array.isArray(value) && !value.length) continue;
    if (c.key === "nativeFunctionDeclarations") {
      if ((value as unknown[]).length > 1000) throw new Error("Native declarations exceed technical count bound");
      value = boundedLlmJson(value);
    }

    wire[c.field] = ["googleSearch", "webSearch"].includes(c.key)
      ? value
        ? [{ type: "function", function: { name: c.key === "webSearch" ? "web_search" : "googleSearch" } }]
        : []
      : value;
  }

  if (
    Array.isArray(wire.nativeFunctionDeclarations) &&
    wire.nativeFunctionDeclarations.length &&
    thinking !== undefined
  )
    throw new Error(
      "ネイティブ関数モードでは既存の thinking（オン/オフ）設定を送信できません。thinking を未設定にするか、関数の定義を空にして通常モードを使ってください。",
    );
  if (Object.keys(wire).length) out.wire = wire;
  return out;
}
