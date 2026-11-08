import { filesReuseEnabled } from './files-gates.js';
// Node Studio catalog: node kinds + models. Every entry is grounded:
// - image models: ../image-models.ts (verified against Kie docs 2026-11-03, in-repo registry)
// - video: Kie docs OpenAPI https://docs.kie.ai/market/bytedance/seedance-2-5 (fetched 2026-11-04);
//   per-second estimate rates from the existing server config (server.ts generationEstimate)
// - voice: Kie docs https://docs.kie.ai/market/elevenlabs/text-to-speech-turbo-2-5 (fetched 2026-11-04)
// - llm: ../chat-models.ts (in-repo KIE endpoints)
// - sfx: Kie docs elevenlabs/sound-effect-v2 (canonical docs.kie.ai page is
//   JS-rendered; schema corroborated 2026-11-04 across KIE's openapi mirrors:
//   text <=5000, loop, duration_seconds 0.5-22, prompt_influence 0-1 default 0.3,
//   output_format enum; same jobs/createTask + recordInfo flow)
// - bgm: Kie docs CURRENT canonical page https://docs.kie.ai/suno-api/generate-music
//   (read via browser 2026-11-04): unified jobs/createTask, model "ai-music-api/generate",
//   input.model V6 | V6_MINI | V6_WILD (V4/V5 discontinued), custom_mode required,
//   title <=80 required in custom mode, duration 10-360 (V6 family only)
// Models with no verified price return no estimate; the quote route answers
// estimate_unavailable rather than inventing a number (PRD requires pre-run cost display).
import { IMAGE_MODELS, imageEstimate } from "../image-models.js";
import { CHAT_MODELS } from "../chat-models.js";
import { CAPABILITY_CONTRACT_VERSION, MODEL_CAPABILITIES, LLM_MODEL_CAPABILITIES, type ModelCapabilities } from "./capabilities.js";
import { estimateOperationCredits } from "./operations.js";

export type NodeKind = "image" | "video" | "voice" | "sfx" | "bgm" | "text" | "llm" | "upload" | "preview";
export type ExecutionMode = "kie-task" | "kie-chat" | "none" | "local-compose";

export type StudioModel = {
  id: string;
  label: string;
  kind: NodeKind;
  executable: boolean;
  // AI provider serving this model (providers/registry.ts). "local" models
  // (ffmpeg compose) never reach a provider.
  provider: "kie" | "local";
  disabledReason?: string;
  execution: ExecutionMode;
  parameters: Record<string, unknown>;
  capabilities: ModelCapabilities; // contractVersion in studioCatalog()
  estimateProviderCredits?: (parameters: Record<string, unknown>, prompt: string, context?: QuoteEstimateContext) => { providerCredits: number; exact: boolean; source: string; basis?: string } | null;
};

// Optional pre-run facts the quote route can supply when a price depends on
// input ASSETS (not just parameters). referenceVideoSeconds = SUM of the
// durations of the current validated reference-video inputs (Seedance
// multimodal scenario 3). Absent/0 = no reference videos. The quote route
// (lead-owned) MUST pass this for bytedance/seedance-2-5 once reference-video
// inputs are ungated, or the estimate silently uses no-video rates.
export type QuoteEstimateContext = { referenceVideoSeconds?: number; operationMedia?: Record<string, { durationSeconds: number | null; width: number | null; height: number | null } | undefined> };

// Provider credits / second, re-verified live 2026-11-05 against the official
// pricing table https://kie.ai/pricing (rows "bytedance/seedance-2-5, {res} {no video|with video}"):
const SEEDANCE_RATES: Record<string, number> = { "480p": 28, "720p": 63, "1080p": 158 }; // no-video (existing server config, unchanged)
const SEEDANCE_REF_VIDEO_RATES: Record<string, number> = { "480p": 17, "720p": 38, "1080p": 95 }; // with reference video(s)

const imageParameters = (modelId: string) => {
  const def = IMAGE_MODELS.find((m) => m.id === modelId);
  if (!def) return {};
  return {
    aspectRatio: def.aspectRatios.length ? { values: def.aspectRatios, required: def.aspectRequired, key: def.aspectKey ?? "aspect_ratio" } : null,
    resolution: def.resolutions ?? null,
    outputFormat: def.outputFormats ?? null,
    maxPromptChars: def.maxPrompt ?? null,
    referenceImages: { required: !!def.refsRequired, max: def.maxRefs },
  };
};

export const STUDIO_MODELS: readonly StudioModel[] = [
  // ---- Local composition (合成プレビュー): server-side ffmpeg. No provider
  // usage, no quote/ticket, no charge - payments ruled (2026-11-04) the PRD's
  // min-1 conversion applies only to KIE-usage conversion, so 0 is exact here.
  // Parameter contract matches the UI v11 CompositionPreview representation:
  // clipOrder (master order across tracks, UI-owned), clipVolume/clipMuted
  // keyed by nodeId, default order = visible spatial order (y then x). ----
  {
    id: "local/ffmpeg-compose",
    label: "合成プレビュー (ローカル合成)",
    kind: "preview",
    executable: true,
    provider: "local",
    execution: "local-compose",
    capabilities: MODEL_CAPABILITIES["local/ffmpeg-compose"],
    parameters: {
      clipOrder: { type: "nodeId[]", doc: "Connected input node ids in composition order; unranked inputs follow the stable incoming edge connection order (never spatial position)." },
      clipVolume: { type: "Record<nodeId, number>", doc: "Per-input volume 0..1 (default 1)." },
      clipMuted: { type: "Record<nodeId, boolean>", doc: "Per-input mute (default false)." },
      imageDurationSeconds: { values: [3], default: 3, doc: "Contained image inputs currently display for 3 seconds." },
      textDurationSeconds: { values: [3], default: 3, doc: "Contained text cards currently display for 3 seconds." },
      audioMode: { enum: ["simultaneous", "sequential"], default: "simultaneous", doc: "Voice/SFX/BGM underlay: all clips start at t=0 (default); sequential is opt-in." },
    },
    estimateProviderCredits: () => ({
      providerCredits: 0,
      exact: true,
      source: "local ffmpeg composition: no provider (KIE) usage",
      basis: "free_local_composition: no provider usage, so the KIE->credit conversion (incl. min-1) never applies (payments 2026-11-04); no reservation (user 2026-11-02).",
    }),
  },
  ...IMAGE_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    kind: "image" as const,
    executable: true,
    provider: "kie" as const,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES[m.id],
    parameters: imageParameters(m.id),
    estimateProviderCredits:
      m.id === "gpt-4o-image"
        ? () => ({
            providerCredits: 6,
            exact: true,
            // Owner product page for this exact KIE model id 4o-image-api, observed via browser 2026-11-04, re-verified unchanged live 2026-11-05:
            // "4O Image API on KIE: just 6 credits per image (~$0.03) - flat, all-inclusive pricing with no
            // hidden parameters." Flat rate: no size/quality/ref-count dependence. One image per task;
            // settle uses actual creditsConsumed. Upgrades the registry "from 6" family lower bound.
            source: "https://kie.ai/4o-image-api",
          })
        : m.id === "grok-imagine-image-to-image"
          ? () => ({
              providerCredits: 4,
              exact: false,
              // QUALIFIED 2026-11-05 (was unqualified) but EXACT:false (main ruling 2026-11-05):
              // the two official sources state DIFFERENT units - pricing table
              // https://kie.ai/pricing row "grok-imagine, image-to-image | 4 | per
              // generation | $0.02" vs owner model page https://kie.ai/grok-imagine
              // (Image To Image tab) "4 credits ($0.02) per image". Sibling table row
              // "grok-imagine, text-to-image | 4.0 | per 2 images" proves a task can emit
              // 2 images; if i2i does and Kie bills per image, actual = 8 vs estimate 4.
              // Settlement charges ACTUAL creditsConsumed, possibly above this estimate,
              // so this is an ESTIMATE, never a cap; no upper bound is invented.
              source: "https://kie.ai/pricing (grok-imagine, image-to-image: 4 credits per generation, verified 2026-11-05)",
              basis: "estimate_unit_ambiguity: 4 credits is the official per-GENERATION row, but the owner page says per IMAGE and a task may emit 2 images (text-to-image sibling bills per 2 images); actual settle can exceed this estimate - it is not an upper bound",
            })
          : () => null, // other image models: only unqualified family "from" lower bounds exist (main 2026-11-04): fail closed
  })),
  {
    id: "bytedance/seedance-2-5",
    provider: "kie" as const,
    label: "Seedance 2.5",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["bytedance/seedance-2-5"],
    parameters: {
      prompt: { maxChars: 20480 },
      resolution: { values: ["480p", "720p", "1080p"], default: "720p" },
      aspectRatio: { values: ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9", "adaptive"], default: "adaptive" },
      duration: { min: 4, max: 30, auto: -1, default: 5 },
      generateAudio: { default: true },
      outputFormat: { values: ["mp4", "mov"], default: "mp4", doc: "Video output format (docs 2026-11-04)" },
      webSearch: { type: "boolean", default: false, doc: "Enable online search (docs 2026-11-04)" },
      draft: { type: "boolean", default: false, doc: "Draft mode: 480p only, draft task valid 7 days (docs 2026-11-04)" },
      referenceImages: { required: false, max: 30 },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) => {
      // Rates re-verified live 2026-11-05, official pricing table https://kie.ai/pricing
      // (rows "bytedance/seedance-2-5, {480p|720p|1080p} {no video|with video}", per second):
      //   480p: 28 no video | 17 with video      720p: 63 | 38      1080p: 158 | 95
      // Billing rule VERBATIM from the CURRENT official doc
      // https://docs.kie.ai/market/bytedance/seedance-2-5 (browser-read 2026-11-05):
      //   "With reference video(s), billing uses a lower per-second price x (total
      //   reference-video duration + output duration); reference images and reference
      //   audio do not add billable seconds. With duration = -1, billing follows the
      //   duration actually generated."
      // referenceVideoSeconds comes from the quote route's validated CURRENT asset
      // metadata (lead-owned validateSeedanceQuoteInput); images/audio contribute 0.
      const duration = Number(p.duration ?? 5); // normalized: unset = 5 here AND in the provider payload
      if (!Number.isFinite(duration) || duration <= 0) return null; // duration=-1 bills the actual generated length: no honest estimate
      const resolution = String(p.resolution ?? "720p");
      if(!context || typeof context.referenceVideoSeconds !== "number") return null;
      const refVideoSeconds = context.referenceVideoSeconds;
      if(!Number.isFinite(refVideoSeconds)||refVideoSeconds<0||refVideoSeconds>30) return null;
      if (Number.isFinite(refVideoSeconds) && refVideoSeconds > 0) {
        const rate = SEEDANCE_REF_VIDEO_RATES[resolution] ?? SEEDANCE_REF_VIDEO_RATES["720p"];
        return {
          providerCredits: rate * (refVideoSeconds + duration), exact: false,
          source: "https://kie.ai/pricing (bytedance/seedance-2-5 with-video per-second rows) + https://docs.kie.ai/market/bytedance/seedance-2-5 (ref-video billing rule), verified 2026-11-05",
          basis: "with_reference_video: lower rate x (reference video seconds + output duration); reference images/audio add no billable seconds (official doc); settle = actual usage",
        };
      }
      const rate = SEEDANCE_RATES[resolution] ?? SEEDANCE_RATES["720p"];
      return { providerCredits: rate * duration, exact: false, source: "https://kie.ai/pricing (bytedance/seedance-2-5 no-video per-second rows, verified 2026-11-05; beta pricing, settle = actual usage)" };
    },
  },
  {
    id: "elevenlabs/text-to-speech-turbo-2-5",
    provider: "kie" as const,
    label: "ElevenLabs TTS Turbo 2.5",
    kind: "voice" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["elevenlabs/text-to-speech-turbo-2-5"],
    parameters: {
      text: { maxChars: 5000 },
      voice: { type: "string", required: true, doc: "https://docs.kie.ai/market/elevenlabs/text-to-speech-turbo-2-5" },
    },
    // QUALIFIED 2026-11-04, re-verified live 2026-11-05 (official pricing table https://kie.ai/pricing row "Elevenlabs Text to Speech, turbo 2.5 | 6.0 per 1000 characters | $0.03"), owner product page https://kie.ai/elevenlabs-tts, Turbo tab:
    // "ElevenLabs TTS Turbo V2.5: 6 credits per 1,000 characters (~$0.03)." The node's text is
    // the prompt (execution.ts voice branch), so the character count is known pre-run.
    // Conservative block estimate (main 2026-11-04): owner per-1k billing granularity is NOT
    // documented, so pro-rata could underquote; ceil to whole 1k blocks can only overquote.
    // This is a conservative basis, NOT a proven upper bound. Settle uses actual creditsConsumed.
    estimateProviderCredits: (_p: Record<string, unknown>, prompt: string) => {
      const chars = (prompt ?? "").length;
      if (chars <= 0) return null;
      return {
        providerCredits: Math.ceil(chars / 1000) * 6, exact: false,
        source: "https://kie.ai/elevenlabs-tts (Turbo 2.5 tab: 6 credits per 1,000 characters)",
        basis: "conservative_block_estimate: ceil(chars/1000) x 6 credits; actual billing granularity unverified, billed on actual usage",
      };
    },
  },
  {
    id: "elevenlabs/sound-effect-v2",
    provider: "kie" as const,
    label: "ElevenLabs Sound Effect V2",
    kind: "sfx" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["elevenlabs/sound-effect-v2"],
    parameters: {
      text: { maxChars: 5000 },
      loop: { type: "boolean", default: false },
      durationSeconds: { min: 0.5, max: 22, step: 0.1, doc: "omitted = model chooses from prompt" },
      promptInfluence: { min: 0, max: 1, step: 0.01, default: 0.3 },
      outputFormat: { values: ["mp3_22050_32","mp3_44100_32","mp3_44100_64","mp3_44100_96","mp3_44100_128","mp3_44100_192","pcm_8000","pcm_16000","pcm_22050","pcm_24000","pcm_44100","pcm_48000","ulaw_8000","alaw_8000","opus_48000_32","opus_48000_64","opus_48000_96","opus_48000_128","opus_48000_192"], default: "mp3_44100_128" },
    },
    // Unknown-cost path (user-settled rule 2026-11-08, phonemsg originals on file): rate
    // unverified (kie.ai/pricing has no sound-effect row; docs page 404s, re-verified
    // 2026-11-05), so NO pre-run estimate exists - this is the unknown-cost branch, not a
    // ban: a saved PM is required (route gate) and settle bills the ACTUAL creditsConsumed
    // the KIE task-status payload reports (model-agnostic extraction). If KIE omits
    // creditsConsumed for this endpoint, settle goes pending_usage - never a guessed bill.
    estimateProviderCredits: () => ({ providerCredits: 0, exact: false, source: "SFX rate unverified 2026-11-05 (kie.ai/pricing no row, docs 404)", basis: "usage_based_actual_credits" }),
  },
  {
    id: "ai-music-api/generate",
    provider: "kie" as const,
    label: "Suno Music (BGM)",
    kind: "bgm" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["ai-music-api/generate"],
    parameters: {
      sunoModel: { values: ["V6", "V6_MINI", "V6_WILD"], default: "V6", doc: "V4/V5 discontinued per current KIE docs" },
      instrumental: { type: "boolean", default: true },
      title: { maxChars: 80, required: true },
      style: { maxChars: 1000 },
      lyrics: { maxChars: 5000 },
      duration: { min: 10, max: 360, doc: "seconds; omitted = model chooses" },
      negativeTags: { maxChars: 1000 },
    },
    // QUALIFIED 2026-11-04, re-verified live 2026-11-05 (official pricing table https://kie.ai/pricing row "Suno, Generate Music | 12.0 per request | $0.06"), owner product page https://kie.ai/suno-api (Generate action playground):
    // "Generate Music costs 12 credits per request (~$0.06)." Verified flat across all three
    // selectable models (V6, V6_MINI, V6_WILD) - the displayed price did not change with the
    // model or any parameter. One createTask call per run; settle uses actual creditsConsumed.
    estimateProviderCredits: () => ({ providerCredits: 12, exact: true, source: "https://kie.ai/suno-api (Generate Music: 12 credits per request, flat across V6/V6_MINI/V6_WILD)" }),
  },
  // ---- Flows-parity operation models (provider docs + owner pricing pages
  // fetched live 2026-11-05; per-model sources in node-studio/operations.ts).
  // All per-second estimates are exact:false with an honest basis: fractional
  // rounding/minimums are unpublished, settle charges ACTUAL usage. ----
  {
    id: "topaz/image-upscale",
    provider: "kie" as const,
    label: "Topaz 画像アップスケール",
    kind: "image" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["topaz/image-upscale"],
    parameters: {
      upscaleFactor: { values: ["2", "4"], default: "2", doc: "Upscale factor (docs 2026-11-05); output long side must stay <=20000px" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("topaz/image-upscale", p, context?.operationMedia),
  },
  {
    id: "topaz/video-upscale",
    provider: "kie" as const,
    label: "Topaz 動画アップスケール",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["topaz/video-upscale"],
    parameters: {
      upscaleFactor: { values: ["1", "2", "4"], default: "2", doc: "Upscale factor (docs 2026-11-05)" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("topaz/video-upscale", p, context?.operationMedia),
  },
  {
    id: "volcengine/video-to-video-lip-sync",
    provider: "kie" as const,
    label: "Volcengine リップシンク",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["volcengine/video-to-video-lip-sync"],
    parameters: {
      mode: { values: ["lite", "basic"], default: "lite", doc: "lite: align_audio options + 240s audio; basic: 210s audio (docs 2026-11-05)" },
      separateVocal: { type: "boolean", doc: "separate_vocal (docs 2026-11-05)" },
      alignAudio: { type: "boolean", doc: "align_audio, lite mode only (docs 2026-11-05)" },
      alignAudioReverse: { type: "boolean", doc: "align_audio_reverse, lite only, requires align_audio (docs 2026-11-05)" },
      templStartSeconds: { type: "number", min: 0, doc: "templ_start_seconds, lite mode only (docs 2026-11-05)" },
      openScenedet: { type: "boolean", doc: "open_scenedet (docs 2026-11-05)" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("volcengine/video-to-video-lip-sync", p, context?.operationMedia),
  },
  {
    id: "infinitalk/from-audio",
    provider: "kie" as const,
    label: "Infinitalk トーキング画像",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["infinitalk/from-audio"],
    parameters: {
      prompt: { maxChars: 5000, required: true },
      resolution: { values: ["480p", "720p"], default: "480p", doc: "480p: 3cr/s, 720p: 12cr/s (owner page 2026-11-05)" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("infinitalk/from-audio", p, context?.operationMedia),
  },
  {
    // Moderation behavior from the official schema
    // https://docs.kie.ai/market/wan/2-7-videoedit (verified live 2026-11-06):
    // nsfw_checker is optional with default false (no additional filtering);
    // the payload never sends nsfw_checker, so the provider default applies.
    // Rates qualified (16/24 credits per second, owner page 2026-11-05);
    // settle bills actual usage. The reference_image role is separately gated
    // in capabilities (alpha channel not verifiable from probed metadata).
    id: "wan/2-7-videoedit",
    provider: "kie" as const,
    label: "WAN 2.7 動画編集",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    capabilities: MODEL_CAPABILITIES["wan/2-7-videoedit"],
    parameters: {
      prompt: { maxChars: 5000 },
      negativePrompt: { maxChars: 500 },
      resolution: { values: ["720p", "1080p"], default: "1080p", doc: "720p: 16cr/s, 1080p: 24cr/s (owner page 2026-11-05)" },
      aspectRatio: { values: ["16:9", "9:16", "1:1", "4:3", "3:4"], doc: "Omitted: close to the input video (docs 2026-11-05)" },
      duration: { min: 0, max: 10, doc: "0 = full input duration (docs 2026-11-05)" },
      audioSetting: { values: ["auto", "origin"], default: "auto", doc: "auto: model decides; origin: keep input audio (docs 2026-11-05)" },
      promptExtend: { type: "boolean", default: true, doc: "prompt_extend (docs 2026-11-05)" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("wan/2-7-videoedit", p, context?.operationMedia),
  },
  ...CHAT_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    kind: "llm" as const,
    provider: "kie" as const,
    executable: m.endpoint.includes("/openai/"), // codex endpoint shape unverified without AI SDK: fail closed
    disabledReason: m.endpoint.includes("/openai/") ? undefined : "このエンドポイント形式は未検証のため無効です",
    execution: "kie-chat" as const,
    capabilities: LLM_MODEL_CAPABILITIES,
    parameters: { prompt: { maxChars: 20000 } },
    // Usage-based display (2026-11-06): exact per-token owner rates are qualified (input 24 /
    // cached-input 0.5 / output 95 credits per 1M tokens, https://kie.ai/deepseek-v4-1-Flash,
    // re-verified live 2026-11-05 in https://kie.ai/pricing) and settle bills exact usage from
    // the provider response usage object (see kie.ts LLM_TOKEN_RATES). A pre-run TOTAL stays
    // unknowable: output length is unpredictable and this provider model does not support
    // max_output_tokens, so any total would be an invented number. The 0-credit usage-based
    // ticket + basis code usage_based_token_rates render the rate card (実費精算) in the
    // confirm dialog instead of a misleading 約0; admission follows the no-reservations
    // billing rule (actual usage settled post-run; new runs blocked only while balance < 0).
    estimateProviderCredits: () => ({ providerCredits: 0, exact: false, source: "https://kie.ai/deepseek-v4-1-Flash", basis: "usage_based_token_rates" }),
  })),
];

export const NODE_TYPES: readonly { kind: NodeKind; label: string; role: "generation" | "input" | "utility"; executable: boolean }[] = [
  { kind: "image", label: "画像生成・編集", role: "generation", executable: true },
  { kind: "video", label: "動画生成", role: "generation", executable: true },
  { kind: "voice", label: "音声生成", role: "generation", executable: true },
  { kind: "sfx", label: "効果音", role: "generation", executable: true },
  { kind: "bgm", label: "BGM", role: "generation", executable: true },
  { kind: "llm", label: "LLM", role: "generation", executable: true },
  { kind: "text", label: "テキスト", role: "input", executable: false },     // static input node, nothing to run
  { kind: "upload", label: "アップロード", role: "input", executable: false },
  { kind: "preview", label: "合成プレビュー", role: "utility", executable: true },
];

export function studioModel(id: string) { return STUDIO_MODELS.find((m) => m.id === id); }
export function nodeTypeDef(kind: string) { return NODE_TYPES.find((t) => t.kind === kind); }

export function studioCatalog() {
  return {
    capabilityContractVersion: CAPABILITY_CONTRACT_VERSION,
    files: { reuseEnabled: filesReuseEnabled() },
    models: STUDIO_MODELS.map((m) => ({
      id: m.id, label: m.label, kind: m.kind, executable: m.executable,
      ...(m.disabledReason ? { disabledReason: m.disabledReason } : {}),
      parameters: m.parameters,
      capabilities: m.capabilities, // exact path: model.capabilities.{inputs,output,exclusiveGroups,unsupportedModes}
    })),
    nodeTypes: NODE_TYPES,
  };
}

// Shared normalization (v3 review): apply catalog defaults BEFORE the
// parametersHash/estimate/provider payload so all three agree. Only defaults
// that are actually sent to the provider are filled; omitted-means-auto values
// (sfx durationSeconds, bgm duration) stay absent.
export function normalizeParameters(modelId: string, kind: string, raw: Record<string, unknown>): Record<string, unknown> {
  const p = { ...(raw ?? {}) };
  if (kind === "video" && modelId === "bytedance/seedance-2-5") {
    if (p.resolution === undefined) p.resolution = "720p";
    if (p.aspectRatio === undefined) p.aspectRatio = "adaptive";
    if (p.duration === undefined) p.duration = 5;
    if (p.generateAudio === undefined) p.generateAudio = true;
  } else if (kind === "sfx") {
    if (p.loop === undefined) p.loop = false;
    if (p.promptInfluence === undefined) p.promptInfluence = 0.3;
    if (p.outputFormat === undefined) p.outputFormat = "mp3_44100_128";
  } else if (kind === "bgm") {
    if (p.sunoModel === undefined) p.sunoModel = "V6";
    if (p.instrumental === undefined) p.instrumental = true;
  }
  return p;
}

// Node with normalized parameters (graph record itself is never mutated).
export function normalizeNode<T extends { data: { kind: string; modelId?: string; parameters?: Record<string, unknown> } }>(node: T): T {
  return { ...node, data: { ...node.data, parameters: normalizeParameters(node.data.modelId ?? "", node.data.kind, node.data.parameters ?? {}) } };
}
