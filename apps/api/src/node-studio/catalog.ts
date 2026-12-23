import { resultOnlyOperationIds, requiredOperationSettings } from "./result-operation.js";
import { StudioError } from "./types.js";
import { publicModelData } from "./public-provider-view.js";
import { currentModelValueFlags, currentModelEnabled, currentNodeTypeEnabled } from "./admin-state.js";
import { llmOrdinaryControls, llmUsesTools, validateLlmParameters } from "../chat-models.js";
import {
  KLING_OMNI_ELEMENT_ROLE_SCHEMA,
  KLING_OMNI_ELEMENT_BINDINGS,
  KLING_OMNI_ELEMENT_RULES,
} from "./audited-model-contracts.js";
import { imageQuoteParameters } from "./image-quote-parameters.js";
import {
  DECLARATIVE_OPERATIONS,
  VEO_RETRIEVAL_OPERATIONS,
  REGISTRATION_OPERATIONS,
  klingOmniTransformation,
} from "./declarative-operation-contracts.js";
import { filesReuseEnabled } from "./files-gates.js";
// Node Studio catalog: node kinds + models. Every entry is grounded:
// - image models: ../image-models.ts (verified against Kie docs 2026-11-03, in-repo registry)
// - video models: ../video-models.ts (verified against Kie docs 2026-11-09, in-repo registry;
//   owner-page-verified pricing only, unverified combos fail closed)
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
// No advance price is invented. Explicit common-task settlement qualifies an
// unknown quote; actual creditsConsumed settles after completion. Availability
// and media compatibility remain separate admission checks.
import { IMAGE_MODELS, imageModelDef, priceImage } from "../image-models.js";
import { VIDEO_MODELS, videoModelDef, priceVideo } from "../video-models.js";
import { CHAT_MODELS, llmEstimateSource, llmRatesCurrent } from "../chat-models.js";
import {
  CAPABILITY_CONTRACT_VERSION,
  MODEL_CAPABILITIES,
  llmCapabilitiesFor,
  type ModelCapabilities,
} from "./capabilities.js";
import { estimateOperationCredits } from "./operations.js";

export type NodeKind =
  "image" | "video" | "voice" | "sfx" | "bgm" | "text" | "llm" | "upload" | "preview" | "image-diff" | "video_edit";

export type ExecutionMode = "kie-task" | "kie-chat" | "none" | "local-compose";

export type StudioModel = {
  id: string;
  label: string;
  // Company that made the model (picker grouping); makerGroup is the Alibaba
  // subfamily (Wan / Qwen / Tongyi). Absent for non-image models.
  maker?: string;
  makerGroup?: string;
  kind: NodeKind;
  executable: boolean;
  // AI provider serving this model (providers/registry.ts). "local" models
  // (ffmpeg compose) never reach a provider.
  provider: "kie" | "local";
  disabledReason?: string;
  selectable?: boolean; // false retains historical lookups but hides discontinued offerings
  settlement?: "provider-actual-credits";
  execution: ExecutionMode;
  parameters: Record<string, unknown>;
  capabilities: ModelCapabilities; // contractVersion in studioCatalog()
  estimateProviderCredits?: (
    parameters: Record<string, unknown>,
    prompt: string,
    context?: QuoteEstimateContext,
  ) => { providerCredits: number; exact: boolean; source: string; basis?: string } | null;
};

// Optional pre-run facts the quote route can supply when a price depends on
// input ASSETS (not just parameters). referenceVideoSeconds = SUM of the
// durations of the current validated reference-video inputs (from verified
// asset metadata). Absent/0 = no reference videos. The quote route MUST pass
// this for every registry video model with reference-video input roles, or
// the estimate would silently use no-video rates; the catalog estimator also
// fails closed (null) when such a model is quoted without the context.
export type QuoteEstimateContext = {
  capabilityInput?: Record<string, unknown>;
  referenceVideoSeconds?: number;
  referenceAudioSeconds?: number;
  referenceImageCount?: number;
  operationMedia?: Record<
    string,
    { durationSeconds: number | null; width: number | null; height: number | null } | undefined
  >;
};

const imageParameters = (modelId: string) => {
  const def = IMAGE_MODELS.find((m) => m.id === modelId);
  if (!def) return {};
  // Reference-mode gating is DERIVED from registry edit* fields (no model-id
  // branches): any future model with edit overrides gets the same behavior.
  const aspectBlockedWithRefs = !!def.editAspectRatios && def.editAspectRatios.length === 0;
  const editAspect = def.editAspectRatios && def.editAspectRatios.length > 0 ? def.editAspectRatios : null;
  return {
    aspectRatio: def.aspectRatios.length
      ? {
          values: def.aspectRatios,
          required: def.aspectRequired,
          key: def.aspectKey ?? "aspect_ratio",
          ...(aspectBlockedWithRefs ? { availableWithReferences: false } : {}),
          ...(editAspect ? { valuesWithReferences: editAspect, requiredWithReferences: !!def.editAspectRequired } : {}),
        }
      : null,
    resolution: def.resolutions
      ? {
          values: def.resolutions,
          required: !!def.resolutionRequired,
          key: def.resolutionKey ?? "resolution",
          ...(def.editResolutions ? { valuesWithReferences: def.editResolutions } : {}),
        }
      : null,
    outputFormat: def.outputFormats ?? null,
    // Presentation aliases follow the owning request binder, not casing rules.
    capabilitySettingKeys: {
      outputFormat: "output_format",
      ...(def.numImages ? { numImages: def.numImages.key } : {}),
    },
    quality: def.qualities?.length ? { values: def.qualities, required: !!def.qualityRequired } : null,
    numImages: def.numImages
      ? { min: def.numImages.min, max: def.numImages.max, default: def.numImages.default }
      : null,
    maxPromptChars: def.maxPrompt ?? null,
    referenceImages: { required: !!def.refsRequired, max: def.maxRefs },
    // Ordinary supported settings beyond the curated set (seed, negative prompt,
    // steps, style...), rendered in the "advanced" collapse. Validated server-side.
    advanced: def.advanced ?? [],
  };
};

// Endpoint-aware settings contract (HIS review 2026-11-09). The server's
// validator resolves a Kie endpoint from the bound roles (video-wire roles ->
// video/ref; reference-image roles -> ref/video; frame roles -> frames/edit;
// primary references -> edit/ref; else text) and applies PER-ENDPOINT aspect
// and duration schemas. The UI must gate on the same resolved mode so it
// never offers values the resolved endpoint rejects:
//   mode = "video" when any capabilities role accepting ["video"] is bound,
//   else "ref" when a non-frames reference-image role is bound,
//   else "frames" when a frame role is bound,
//   else "edit" when the primary reference_images role is bound, else "text".
// valuesByEndpoint carries every per-endpoint override the registry declares
// (frames inherits the edit override, materialized here so the UI needs no
// fallback rule). valuesWithReferences stays for image-style gating compat.
// Display metadata only. Source: https://docs.kie.ai/market/kling/kling-3-0
// Capture positions are milliseconds on the VIDEO reference material, never
// output-timeline values. No default, coercion or request change is performed.
const capabilityFieldPresentation: Record<string, Record<string, unknown>> = {
  "kling-3.0": {
    elements: {
      start_time: {
        label: "動画素材の開始位置 (ms)",
        group: "video-capture",
        helper: "切り出す長さ: 3,000-8,000 ms",
        visibleWhenReference: { path: "element_input_urls", kind: "video" },
      },
      end_time: {
        label: "動画素材の終了位置 (ms)",
        group: "video-capture",
        helper: "切り出す長さ: 3,000-8,000 ms",
        visibleWhenReference: { path: "element_input_urls", kind: "video" },
      },
    },
  },
};

const videoParameters = (modelId: string) => {
  const def = VIDEO_MODELS.find((m) => m.id === modelId);
  if (!def) return {};
  const a = def.aspectRatios ?? [];
  const aspectByEndpoint = def.aspectByEndpoint
    ? Object.fromEntries(
        Object.entries(def.aspectByEndpoint).map(([ek, ov]) => [
          ek,
          {
            values: ov.values ?? [],
            ...(ov.key ? { key: ov.key } : {}),
            ...(ov.required ? { required: true } : {}),
            ...(ov.default ? { default: ov.default } : {}),
          },
        ]),
      )
    : undefined;
  if (aspectByEndpoint && def.aspectByEndpoint?.edit && !aspectByEndpoint.frames && def.framesModel)
    aspectByEndpoint.frames = aspectByEndpoint.edit;
  const editAspect = def.aspectByEndpoint?.edit;
  const durationByEndpoint =
    def.videoDurations || def.videoDurationRange
      ? {
          video: def.videoDurations
            ? { values: def.videoDurations }
            : {
                min: def.videoDurationRange![0],
                max: def.videoDurationRange![1],
                step: def.videoDurationRange![2] ?? 1,
              },
        }
      : undefined;
  return {
    aspectRatio: a.length
      ? {
          values: a,
          required: !!def.aspectRequired,
          key: def.aspectKey ?? "aspect_ratio",
          ...(def.aspectDefault ? { default: def.aspectDefault } : {}),
          ...(editAspect
            ? { valuesWithReferences: editAspect.values ?? [], requiredWithReferences: !!editAspect.required }
            : {}),
          ...(aspectByEndpoint ? { valuesByEndpoint: aspectByEndpoint } : {}),
        }
      : null,
    resolution: def.resolutions
      ? {
          values: def.resolutions,
          required: !!def.resolutionRequired,
          key: def.resolutionKey ?? "resolution",
          ...(def.resolutionDefault ? { default: def.resolutionDefault } : {}),
          ...(def.editResolutions ? { valuesWithReferences: def.editResolutions } : {}),
        }
      : null,
    duration: def.durations
      ? {
          values: def.durations,
          ...(def.durationDefault !== undefined ? { default: def.durationDefault } : {}),
          ...(durationByEndpoint ? { valuesByEndpoint: durationByEndpoint } : {}),
        }
      : def.durationRange
        ? {
            min: def.durationRange[0],
            max: def.durationRange[1],
            step: def.durationRange[2] ?? 1,
            ...(def.durationAuto !== undefined ? { auto: def.durationAuto } : {}),
            ...(def.durationDefault !== undefined ? { default: def.durationDefault } : {}),
            ...(durationByEndpoint ? { valuesByEndpoint: durationByEndpoint } : {}),
          }
        : null,
    capabilitySettingKeys: { outputFormat: "output_format", ...(def.audioKey ? { generateAudio: def.audioKey } : {}) },
    ...(capabilityFieldPresentation[def.id]
      ? { capabilityFieldPresentation: capabilityFieldPresentation[def.id] }
      : {}),
    generateAudio: def.audioKey ? { default: def.audioDefault ?? false, required: !!def.audioRequired } : null,
    outputFormat: def.outputFormats
      ? { values: def.outputFormats, ...(def.outputFormatDefault ? { default: def.outputFormatDefault } : {}) }
      : null,
    maxPromptChars: def.maxPrompt ?? null,
    referenceImages: { required: !!def.refsRequired, max: def.maxRefs },
    // Ordinary supported settings beyond the curated set (seed, web_search,
    // draft, resolution-mode...), rendered in the "advanced" collapse.
    // Validated server-side; unknown keys are rejected.
    advanced: def.advanced ?? [],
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
      clipOrder: {
        type: "nodeId[]",
        doc: "Connected input node ids in composition order; unranked inputs follow the stable incoming edge connection order (never spatial position).",
      },
      clipVolume: { type: "Record<nodeId, number>", doc: "Per-input volume 0..1 (default 1)." },
      clipMuted: { type: "Record<nodeId, boolean>", doc: "Per-input mute (default false)." },
      imageDurationSeconds: { values: [3], default: 3, doc: "Contained image inputs currently display for 3 seconds." },
      textDurationSeconds: { values: [3], default: 3, doc: "Contained text cards currently display for 3 seconds." },
      audioMode: {
        enum: ["simultaneous", "sequential"],
        default: "simultaneous",
        doc: "Voice/SFX/BGM underlay: all clips start at t=0 (default); sequential is opt-in.",
      },
    },
    estimateProviderCredits: () => ({
      providerCredits: 0,
      exact: true,
      source: "local ffmpeg composition: no provider (KIE) usage",
      basis:
        "free_local_composition: no provider usage, so the KIE->credit conversion (incl. min-1) never applies (payments 2026-11-04); no reservation (user 2026-11-02).",
    }),
  },
  ...IMAGE_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    maker: m.maker,
    ...(m.makerGroup ? { makerGroup: m.makerGroup } : {}),
    kind: "image" as const,
    executable: !m.disabledReason,
    provider: "kie" as const,
    ...(m.disabledReason ? { disabledReason: m.disabledReason } : {}),
    ...("selectable" in m && m.selectable === false ? { selectable: false } : {}),
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES[m.id],
    parameters: imageParameters(m.id),
    // ONE generic estimator over declarative registry pricing (owner-page
    // verified). Unpriced models return null; the separate settlement policy
    // admits unknown quotes only for documented common-task actual usage. numImages multiplies per-image
    // rates (Wan n); per-reference charges (Seedream input images) use the
    // quote context's resolved reference count and downgrade exact when it is
    // absent (never silently exact).
    estimateProviderCredits: (parameters: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) => {
      const def = imageModelDef(m.id);
      if (!def) return null;
      const projected = imageQuoteParameters(def, parameters, context?.capabilityInput);
      if (!projected) return null;
      parameters = projected;
      const refCount = context?.referenceImageCount ?? 0;
      // Registry-declared pricing dimensions: the size preset rides the
      // aspectRatio parameter slot (image_size models), and a byQuality price
      // may key off an advanced parameter (ideogram rendering_speed).
      const advParams = (parameters?.advanced ?? {}) as Record<string, unknown>;
      const qk = def.pricing?.qualityKey;
      const est = priceImage(def, {
        resolution: typeof parameters?.resolution === "string" ? parameters.resolution : undefined,
        quality:
          typeof parameters?.quality === "string"
            ? parameters.quality
            : qk && typeof advParams[qk] === "string"
              ? (advParams[qk] as string)
              : undefined,
        size: typeof parameters?.aspectRatio === "string" ? parameters.aspectRatio : undefined,
        referenceCount: refCount,
      });
      if (!est) return null;
      const n = typeof parameters?.numImages === "number" ? parameters.numImages : 1;
      const exact = est.exact && !(def.pricing?.refCredits && context?.referenceImageCount === undefined);
      return { ...est, providerCredits: est.providerCredits * n, exact };
    },
  })),
  // Video generation models: ALL derived from the video-models registry
  // (videoCapabilitiesFor / videoParameters / priceVideo). The Seedance 2.5
  // entry this replaces is reproduced by its registry def: byte-identical id,
  // defaults (720p/adaptive/5s/audio on) and per-second rates (28/63/158
  // no-video, 17/38/95 with reference video, kie.ai/pricing verified).
  ...VIDEO_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    maker: m.maker,
    ...(m.makerGroup ? { makerGroup: m.makerGroup } : {}),
    kind: "video" as const,
    executable: !m.disabledReason,
    provider: "kie" as const,
    ...(m.disabledReason ? { disabledReason: m.disabledReason } : {}),
    ...("selectable" in m && m.selectable === false ? { selectable: false } : {}),
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES[m.id],
    parameters: videoParameters(m.id),
    // ONE generic estimator over declarative registry pricing (owner-page
    // verified). Unpriced/unverifiable costs return null; documented common-task
    // settlement may admit unknown quotes after all input checks. Reference-video
    // billing needs the quote context's verified referenceVideoSeconds: a
    // model with video input roles and no context estimates null (never the
    // cheaper no-video rate, which is what the old Seedance estimator guarded).
    estimateProviderCredits: (parameters: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) => {
      const def = videoModelDef(m.id);
      if (!def) return null;
      const takesVideoInput = (def.extraRefRoles ?? []).some((r) => r.wire === "video");
      if (takesVideoInput && typeof context?.referenceVideoSeconds !== "number") return null;
      // Audio-driven billing (avatar/speech): needs verified input-audio
      // seconds; undocumented length basis always fails closed.
      if (
        def.pricing?.audioDriven &&
        (def.pricing.audioBillingUnknown ||
          typeof context?.referenceAudioSeconds !== "number" ||
          context.referenceAudioSeconds <= 0)
      )
        return null;
      const advParams = (parameters?.advanced ?? {}) as Record<string, unknown>;
      const fk = def.durationFromFrames;
      return priceVideo(def, {
        resolution: typeof parameters?.resolution === "string" ? parameters.resolution : undefined,
        duration: parameters?.duration !== undefined ? Number(parameters.duration) : undefined,
        audioOn: typeof parameters?.generateAudio === "boolean" ? parameters.generateAudio : undefined,
        referenceVideoSeconds: context?.referenceVideoSeconds ?? 0,
        referenceAudioSeconds: context?.referenceAudioSeconds ?? 0,
        referenceImageCount: context?.referenceImageCount ?? 0,
        numFrames:
          fk && typeof advParams[fk.numFramesKey] === "number" ? (advParams[fk.numFramesKey] as number) : undefined,
        fps: fk && typeof advParams[fk.fpsKey] === "number" ? (advParams[fk.fpsKey] as number) : undefined,
      });
    },
  })),
  {
    id: "elevenlabs/text-to-speech-turbo-2-5",
    provider: "kie" as const,
    label: "ElevenLabs TTS Turbo 2.5",
    kind: "voice" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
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
        providerCredits: Math.ceil(chars / 1000) * 6,
        exact: false,
        source: "https://kie.ai/elevenlabs-tts (Turbo 2.5 tab: 6 credits per 1,000 characters)",
        basis:
          "conservative_block_estimate: ceil(chars/1000) x 6 credits; actual billing granularity unverified, billed on actual usage",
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
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["elevenlabs/sound-effect-v2"],
    parameters: {
      text: { maxChars: 5000 },
      loop: { type: "boolean", default: false },
      durationSeconds: { min: 0.5, max: 22, step: 0.1, doc: "omitted = model chooses from prompt" },
      promptInfluence: { min: 0, max: 1, step: 0.01, default: 0.3 },
      outputFormat: {
        values: [
          "mp3_22050_32",
          "mp3_44100_32",
          "mp3_44100_64",
          "mp3_44100_96",
          "mp3_44100_128",
          "mp3_44100_192",
          "pcm_8000",
          "pcm_16000",
          "pcm_22050",
          "pcm_24000",
          "pcm_44100",
          "pcm_48000",
          "ulaw_8000",
          "alaw_8000",
          "opus_48000_32",
          "opus_48000_64",
          "opus_48000_96",
          "opus_48000_128",
          "opus_48000_192",
        ],
        default: "mp3_44100_128",
      },
    },
    // Unknown-cost path (user-settled rule 2026-11-08, phonemsg originals on file): rate
    // unverified (kie.ai/pricing has no sound-effect row; docs page 404s, re-verified
    // 2026-11-05), so NO pre-run estimate exists - this is the unknown-cost branch, not a
    // ban: a saved PM is required (route gate) and settle bills the ACTUAL creditsConsumed
    // the KIE task-status payload reports (model-agnostic extraction). If KIE omits
    // creditsConsumed for this endpoint, settle goes pending_usage - never a guessed bill.
    estimateProviderCredits: () => ({
      providerCredits: 0,
      exact: false,
      source: "SFX rate unverified 2026-11-05 (kie.ai/pricing no row, docs 404)",
      basis: "usage_based_actual_credits",
    }),
  },
  {
    id: "ai-music-api/generate",
    provider: "kie" as const,
    label: "Suno Music (BGM)",
    kind: "bgm" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["ai-music-api/generate"],
    parameters: {
      capabilitySettingKeys: { sunoModel: "model", negativeTags: "negative_tags" },
      sunoModel: {
        values: ["V6", "V6_MINI", "V6_WILD"],
        default: "V6",
        doc: "V4/V5 discontinued per current KIE docs",
      },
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
    estimateProviderCredits: () => ({
      providerCredits: 12,
      exact: true,
      source: "https://kie.ai/suno-api (Generate Music: 12 credits per request, flat across V6/V6_MINI/V6_WILD)",
    }),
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
    // Kie market utility family (docs.kie.ai/market/topaz); company: Topaz Labs.
    maker: "Topaz Labs",
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["topaz/image-upscale"],
    parameters: {
      upscaleFactor: {
        values: ["1", "2", "4"],
        default: "2",
        doc: "Upscale factor. https://docs.kie.ai/market/topaz/image-upscale.md (2026-11-13)",
      },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("topaz/image-upscale", p, context?.operationMedia),
  },
  {
    id: "topaz/video-upscale",
    provider: "kie" as const,
    label: "Topaz 動画アップスケール",
    // Kie market utility family (docs.kie.ai/market/topaz); company: Topaz Labs.
    maker: "Topaz Labs",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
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
    // Company: Volcengine (ByteDance cloud; docs.kie.ai/market/volcengine).
    maker: "Volcengine",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["volcengine/video-to-video-lip-sync"],
    parameters: {
      mode: {
        values: ["lite", "basic"],
        default: "lite",
        doc: "lite: align_audio options + 240s audio; basic: 210s audio (docs 2026-11-05)",
      },
      separateVocal: { type: "boolean", doc: "separate_vocal (docs 2026-11-05)" },
      alignAudio: { type: "boolean", doc: "align_audio, lite mode only (docs 2026-11-05)" },
      alignAudioReverse: {
        type: "boolean",
        doc: "align_audio_reverse, lite only, requires align_audio (docs 2026-11-05)",
      },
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
    // Company: MeiGen-AI (Infinitalk owner; docs.kie.ai/market/infinitalk).
    maker: "MeiGen-AI",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["infinitalk/from-audio"],
    parameters: {
      prompt: { maxChars: 5000, required: true },
      resolution: {
        values: ["480p", "720p"],
        default: "480p",
        doc: "480p: 3cr/s, 720p: 12cr/s (owner page 2026-11-05)",
      },
      seed: {
        type: "number",
        label: "シード",
        doc: "Optional reproducibility seed. https://docs.kie.ai/market/infinitalk/from-audio.md (2026-11-13)",
      },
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
    // Company: Alibaba, Wan subfamily (docs.kie.ai/market/wan).
    maker: "Alibaba",
    makerGroup: "Wan",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    settlement: "provider-actual-credits" as const,
    capabilities: MODEL_CAPABILITIES["wan/2-7-videoedit"],
    parameters: {
      prompt: { maxChars: 5000 },
      negativePrompt: { maxChars: 500 },
      resolution: {
        values: ["720p", "1080p"],
        default: "1080p",
        doc: "720p: 16cr/s, 1080p: 24cr/s (owner page 2026-11-05)",
      },
      aspectRatio: {
        values: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        doc: "Omitted: close to the input video (docs 2026-11-05)",
      },
      duration: {
        min: 0,
        max: 10,
        valueLabels: { "0": "元動画と同じ" },
        doc: "0 = full input duration (docs 2026-11-05)",
      },
      audioSetting: {
        values: ["auto", "origin"],
        default: "auto",
        doc: "auto: model decides; origin: keep input audio (docs 2026-11-05)",
      },
      promptExtend: { type: "boolean", default: true, doc: "prompt_extend (docs 2026-11-05)" },
    },
    estimateProviderCredits: (p: Record<string, unknown>, _prompt: string, context?: QuoteEstimateContext) =>
      estimateOperationCredits("wan/2-7-videoedit", p, context?.operationMedia),
  },
  ...CHAT_MODELS
    // Boot-time stale-rate filter (review 2026-11-09): a model whose
    // owner-stated promo validity has ended leaves the picker, same as any
    // unqualified model. Dispatch + settlement re-check independently, so a
    // long-running process still cannot charge from a stale rate.
    .filter((m) => llmRatesCurrent(m, new Date()))
    .map((m) => ({
      id: m.id,
      label: m.label,
      // Company that made the model (two-level picker grouping, same as IMG/VID).
      maker: m.maker,
      kind: "llm" as const,
      provider: "kie" as const,
      // Every registry model is billing-qualified (chat-models.ts); unqualified
      // models are never in the registry, so they are never offered or runnable.
      executable: true,
      execution: "kie-chat" as const,
      capabilities: llmCapabilitiesFor(m.id),
      parameters: {
        ...Object.fromEntries(
          llmOrdinaryControls(m.id).map((c) => [
            c.key,
            { type: c.type === "json" ? "string" : c.type, json: c.type === "json", label: c.label, doc: c.sourceUrl },
          ]),
        ),
        prompt: { maxChars: 20000 },
        // Registry-declared reasoning/thinking control, generic UI rendering;
        // validated server-side against the same registry (validateLlmParameters).
        ...(m.effort && m.effort.field !== "thinkingFlag"
          ? {
              reasoningEffort: {
                values: [...m.effort.values],
                doc: `${m.effort.field} (docs ${m.provenance.fetched}: ${m.provenance.docs})`,
              },
            }
          : {}),
        ...(m.effort?.field === "thinkingFlag"
          ? {
              thinking: {
                type: "boolean",
                default: false,
                doc: `thinkingFlag (docs ${m.provenance.fetched}: ${m.provenance.docs})`,
              },
            }
          : {}),
      },
      // Usage-based display: settlement is per the registry contract
      // (chat-models.ts) - exact per-token owner rates for token-rates models,
      // or the provider-rendered credits_consumed for provider-credits models
      // (claude). A pre-run TOTAL stays unknowable (output length is
      // unpredictable), so any total would be an invented number. The 0-credit
      // usage-based ticket + basis code render the rate card (実費精算) in the
      // confirm dialog instead of a misleading 約0; admission follows the no-reservations
      // billing rule (actual usage settled post-run; new runs blocked only while balance < 0).
      estimateProviderCredits: (parameters: Record<string, unknown>) => {
        const tools = llmUsesTools(validateLlmParameters(m.id, parameters ?? {}));
        return {
          providerCredits: 0,
          exact: false,
          source: tools ? m.provenance.docs : llmEstimateSource(m),
          basis:
            tools || m.settlement.kind === "provider-credits"
              ? "usage_based_provider_credits"
              : "usage_based_token_rates",
        };
      },
    })),
];

// New provider operations reuse ordinary node kinds and v2 declarations.
// Existing IDs keep legacy behavior and receive their v2 contract in capabilities.
// Reviewed request/response and retained-output contract; listing does not dispatch.
const reviewedRetrievalOperations = VEO_RETRIEVAL_OPERATIONS;

for (const operation of [
  ...DECLARATIVE_OPERATIONS,
  ...reviewedRetrievalOperations,
  ...REGISTRATION_OPERATIONS,
  klingOmniTransformation(KLING_OMNI_ELEMENT_ROLE_SCHEMA, KLING_OMNI_ELEMENT_BINDINGS, KLING_OMNI_ELEMENT_RULES),
]) {
  if (STUDIO_MODELS.some((m) => m.id === operation.id)) continue;
  const contract = operation.contract;
  const output = contract.outputs?.find((o) => o.primary && o.kind !== "structured")?.kind;
  const capabilities: ModelCapabilities = {
    inputs: [],
    output: { type: output && output !== "structured" ? output : "text", doc: "Declared named results" },
    contract,
  };
  (STUDIO_MODELS as StudioModel[]).push({
    id: operation.id,
    label: operation.label,
    maker: operation.maker,
    kind: operation.kind,
    provider: "kie",
    execution: "kie-task",
    executable: true,
    parameters: {},
    capabilities,
    ...(operation.billing === "common-task-actual-credits" ? { settlement: "provider-actual-credits" as const } : {}),
    estimateProviderCredits: () =>
      operation.billing === "documented-free"
        ? { providerCredits: 0, exact: true, source: operation.sourceUrls[0], basis: "documented_free_registration" }
        : null,
  });
}

// Keep lookup/execution and historical runs intact. Only create-node discovery
// excludes operations already exposed beside Run on their source model.
const resultOnlyModels = resultOnlyOperationIds(STUDIO_MODELS);

export const NODE_TYPES: readonly {
  kind: NodeKind;
  label: string;
  role: "generation" | "input" | "utility";
  executable: boolean;
}[] = [
  { kind: "image", label: "画像生成・編集", role: "generation", executable: true },
  { kind: "video", label: "動画生成", role: "generation", executable: true },
  { kind: "voice", label: "音声生成", role: "generation", executable: true },
  { kind: "sfx", label: "効果音", role: "generation", executable: true },
  { kind: "bgm", label: "BGM", role: "generation", executable: true },
  { kind: "llm", label: "LLM", role: "generation", executable: true },
  { kind: "text", label: "テキスト", role: "input", executable: false }, // static input node, nothing to run
  { kind: "upload", label: "アップロード", role: "input", executable: false },
  { kind: "preview", label: "合成プレビュー", role: "utility", executable: true },
  // DIF: in-canvas image comparison viewer. Client-rendered only - nothing to
  // run, quote or charge; inputs are validated by the shared edge contract.
  { kind: "image-diff", label: "画像比較", role: "utility", executable: false },
  { kind: "video_edit", label: "動画編集", role: "utility", executable: false }, // VED: document-ops node (app/video-edit.ts), never quoted/run
];

export function studioModel(id: string) {
  return STUDIO_MODELS.find((m) => m.id === id);
}

export function nodeTypeDef(kind: string) {
  return NODE_TYPES.find((t) => t.kind === kind);
}

// Creation policy only. Definitions and saved-node execution stay independent.
export function nodeTypeCreatable(kind: string) {
  const type = nodeTypeDef(kind);
  return (
    !!type &&
    (type.role === "generation" || STUDIO_MODELS.some((m) => m.kind === kind)
      ? STUDIO_MODELS.some((m) => m.kind === kind && m.selectable !== false && currentModelEnabled(m.id))
      : currentNodeTypeEnabled(kind))
  );
}

export function requireCreatableNodes(
  graph: { nodes: { id: string; data: { kind: string } }[] },
  previous?: { nodes: { id: string; data: { kind: string } }[] },
) {
  const existing = new Map(previous?.nodes.map((n) => [n.id, n.data.kind]) ?? []);
  for (const node of graph.nodes)
    if (existing.get(node.id) !== node.data.kind && !nodeTypeCreatable(node.data.kind))
      throw new StudioError(403, "node_type_unavailable", "この種類のノードは現在追加できません。");
}

export function studioCatalog() {
  return {
    capabilityContractVersion: CAPABILITY_CONTRACT_VERSION,
    files: { reuseEnabled: filesReuseEnabled() },
    models: STUDIO_MODELS.filter((m) => m.selectable !== false && currentModelEnabled(m.id)).map((m) =>
      publicModelData({
        id: m.id,
        label: m.label,
        kind: m.kind,
        executable: m.executable,
        ...(resultOnlyModels.has(m.id) ? { creatable: false } : {}),
        ...currentModelValueFlags(m.id),
        ...(m.maker ? { maker: m.maker } : {}),
        ...(m.makerGroup ? { makerGroup: m.makerGroup } : {}),
        ...(m.disabledReason ? { disabledReason: m.disabledReason } : {}),
        parameters: m.parameters,
        capabilities: m.capabilities, // exact path: model.capabilities.{inputs,output,exclusiveGroups,unsupportedModes}
      }),
    ),
    nodeTypes: NODE_TYPES.map((type) => ({ ...type, creatable: nodeTypeCreatable(type.kind) })),
  };
}

// Shared normalization (v3 review): apply catalog defaults BEFORE the
// parametersHash/estimate/provider payload so all three agree. Only defaults
// that are actually sent to the provider are filled; omitted-means-auto values
// (sfx durationSeconds, bgm duration) stay absent.
export function normalizeParameters(
  modelId: string,
  kind: string,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const p = { ...(raw ?? {}) };
  // Explicit v2 settings are validated by the shared contract, not v1 default
  // injection or key remapping. Old saved settings are preserved untouched.
  if (p.capabilityVersion === 2) {
    // Saved result-operation nodes retry without a fresh resultAction selection.
    // Quote, run, hash and dispatch all pass here. Materialize only this class's
    // declared required defaults; never mutate saved data or overwrite choices.
    const contract = resultOnlyModels.has(modelId) ? studioModel(modelId)?.capabilities.contract : undefined;
    const settings = p.capabilitySettings;
    if (contract && settings && typeof settings === "object" && !Array.isArray(settings))
      return { ...p, capabilitySettings: requiredOperationSettings(contract, settings as Record<string, unknown>) };
    return p;
  }

  if (kind === "video" && videoModelDef(modelId)) {
    const def = videoModelDef(modelId)!;
    // Only defaults that are actually sent to the provider are filled, so the
    // parametersHash, estimate and provider payload agree (v3 review rule).
    // Endpoint-aware defaults (HIS repro 2026-11-09): a default the RESOLVED
    // endpoint would reject must not be normalized into an explicit value -
    // buildVideoTask/validateVideoRequest apply the endpoint-appropriate
    // default instead, while an explicit invalid selection still fails.
    if (p.aspectRatio === undefined && def.aspectDefault !== undefined && !def.aspectByEndpoint)
      p.aspectRatio = def.aspectDefault;
    if (
      p.resolution === undefined &&
      def.resolutionDefault !== undefined &&
      (!def.editResolutions || def.editResolutions.includes(def.resolutionDefault))
    )
      p.resolution = def.resolutionDefault;
    if (
      p.duration === undefined &&
      def.durationDefault !== undefined &&
      (!def.videoDurations || def.videoDurations.includes(def.durationDefault))
    )
      p.duration = def.durationDefault;
    if (p.generateAudio === undefined && def.audioDefault !== undefined) p.generateAudio = def.audioDefault;
    // Backward compatibility (main 2026-11-09): pre-registry Seedance nodes
    // stored webSearch/draft as TOP-LEVEL parameters; the registry exposes
    // them as advanced keys (web_search/draft). Fold any legacy top-level key
    // into advanced under its provider wire name so existing nodes keep
    // running with the same provider payload - never rejected, never
    // silently dropped. An explicit advanced value wins over the legacy slot.
    // Generic over the def's advanced list: no per-model branches.
    const curated = new Set(["aspectRatio", "resolution", "duration", "generateAudio", "outputFormat", "advanced"]);
    const advancedKeys = new Set((def.advanced ?? []).map((a) => a.key));
    for (const k of Object.keys(p)) {
      if (curated.has(k)) continue;
      const wire = k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
      if (!advancedKeys.has(wire)) continue;
      const adv = { ...((p.advanced as Record<string, unknown> | undefined) ?? {}) };
      if (adv[wire] === undefined) adv[wire] = p[k];
      p.advanced = adv;
      delete p[k];
    }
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
export function normalizeNode<
  T extends { data: { kind: string; modelId?: string; parameters?: Record<string, unknown> } },
>(node: T): T {
  return {
    ...node,
    data: {
      ...node.data,
      parameters: normalizeParameters(node.data.modelId ?? "", node.data.kind, node.data.parameters ?? {}),
    },
  };
}
