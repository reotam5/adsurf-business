// Model capability contract (contractVersion 1, 2026-11-04).
// ONE machine-readable contract consumed by: socket rendering, connection
// validation, contextual suggestions, persisted sourceHandle/targetHandle
// bindings, and execution field mapping. Exposed at studioCatalog() as
// model.capabilities. Only truly adapter-implemented ports are declared;
// unsupported provider modes are listed in unsupportedModes, never silently
// accepted or dropped. Provider sources cited per model (fetched 2026-11-04).

export const CAPABILITY_CONTRACT_VERSION = 1;

export type WireType = "image" | "video" | "audio" | "text";

// A named input role on a model. Persisted as StudioEdge.targetHandle.
export type ModelInputRole = {
  role: string;
  enabled?: boolean;        // false = mapped but gated: UI shows unavailable, execution rejects
  disabledReason?: string;
  accepts: WireType[];
  min: number;            // 0 = optional
  max: number | null;     // assets bound to the role; null = unbounded
  required: boolean;      // run-time badge + pre-run validation
  ordered?: boolean;      // order is semantic (composition clipOrder)
  // Machine-readable execution mapping: the provider/execution field(s) this
  // role feeds, by binding count where the mode depends on it.
  mapping:
    | { kind: "field"; field: string }                                  // role assets -> one array/scalar field
    | { kind: "byCount"; one: { field: string }; many: { field: string } } // count-dependent field choice
    | { kind: "promptContext" }                                         // concatenated upstream text -> prompt/text
    | { kind: "composeClips" };                                         // ordered composition tracks
  doc: string;
};

// A node has exactly ONE output. "media" kinds resolve per node state:
// upload resolves from the chosen asset's kind; preview resolves from its
// latest run's asset kind. Until resolved the UI must show the output as
// unknown/non-connectable - never assume video.
export type ModelOutput =
  | { type: WireType; doc: string }
  | { type: "resolvable", resolvesFrom: "assetId" | "latestRunAsset", candidates: WireType[]; doc: string };

export type ModelCapabilities = {
  inputs: ModelInputRole[];
  output: ModelOutput;
  // Mutually exclusive role GROUPS: at most one group may be bound per run
  // (e.g. Seedance first/last-frame scenario vs each reference scenario).
  exclusiveGroups?: string[][];
  unsupportedModes?: string[]; // documented provider modes this adapter does NOT implement
};

const promptContext = (doc: string, fieldNote?: string): ModelInputRole => ({
  role: "prompt_context", accepts: ["text"], min: 0, max: null, required: false,
  mapping: { kind: "promptContext" }, doc: fieldNote ? `${doc} (${fieldNote})` : doc,
});

const textOnlyOut = (type: WireType, doc: string): ModelOutput => ({ type, doc });

// ---- Seedance 2.5 --------------------------------------------------------
// https://docs.kie.ai/market/bytedance/seedance-2-5 (fetched 2026-11-04):
// THREE mutually exclusive scenarios (official note + example): (1) First
// Frame; (2) First & Last Frames (last_frame_url cannot stand alone);
// (3) Multimodal Reference-to-Video - reference_image_urls (<=30,
// jpeg/png/webp <30MB), reference_video_urls (<=10, mp4/mov/mkv, 480p/720p,
// 2-30s each, <=30s total) and reference_audio_urls (<=10, wav/mp3/aac/ogg,
// 2-30s each, <=30s total) COMBINE FREELY within scenario 3 (the official
// example sends all three together). Frames XOR multimodal-reference only.
// prompt max 20480 chars.
// generate_audio is an OUTPUT setting, not an input capability.
export const SEEDANCE_CAPABILITIES: ModelCapabilities = {
  inputs: [
    { role: "first_frame", accepts: ["image"], min: 0, max: 1, required: false,
      mapping: { kind: "field", field: "first_frame_url" },
      doc: "Start frame image. Selecting the frames scenario excludes all reference scenarios." },
    { role: "last_frame", accepts: ["image"], min: 0, max: 1, required: false,
      mapping: { kind: "field", field: "last_frame_url" },
      doc: "End frame image; REQUIRES first_frame (provider: cannot be passed alone)." },
    { role: "reference_images", accepts: ["image"], min: 0, max: 30, required: false,
      mapping: { kind: "field", field: "reference_image_urls" },
      doc: "Up to 30 reference images (jpeg/png/webp, <30MB each). Combines freely with reference videos/audios; excludes the frames scenario." },
    { role: "reference_videos",
      accepts: ["video"], min: 0, max: 10, required: false,
      mapping: { kind: "field", field: "reference_video_urls" },
      doc: "Up to 10 reference videos (mp4/mov/mkv, 480p/720p, 24-60fps, 2-30s each, <=30s total, <=200MB). Combines freely with reference images/audios; excludes the frames scenario." },
    { role: "reference_audios",
      accepts: ["audio"], min: 0, max: 10, required: false,
      mapping: { kind: "field", field: "reference_audio_urls" },
      doc: "Up to 10 reference audios (wav/mp3/aac/ogg, 2-30s each, <=30s total, <=15MB). Combines freely with reference images/videos; excludes the frames scenario." },
    promptContext("Text context feeding the prompt", "prompt required at run, <=20480 chars"),
  ],
  output: textOnlyOut("video", "Generated video asset (mp4)."),
  exclusiveGroups: [["first_frame", "last_frame"], ["reference_images", "reference_videos", "reference_audios"]],
  // Audio references use byte-bound contained metadata at quote and execution.
  // Video quotes bind current byte-bound identity, timing and workflow output epoch.
  unsupportedModes: [],
};

// ---- Grok Imagine image-to-image -----------------------------------------
// https://docs.kie.ai/market/grok-imagine/image-to-image (fetched 2026-11-04):
// image_urls REQUIRED 1-5 (jpeg/png/webp <=10MB each); prompt optional <=390000.
export const GROK_I2I_CAPABILITIES: ModelCapabilities = {
  inputs: [
    { role: "reference_images", accepts: ["image"], min: 1, max: 5, required: true,
      mapping: { kind: "field", field: "image_urls" }, doc: "1-5 reference images (required)." },
    promptContext("Optional text context", "<=390000 chars"),
  ],
  output: textOnlyOut("image", "Generated image asset."),
};

// ---- GPT-4o Image ---------------------------------------------------------
// https://docs.kie.ai/4o-image-api/generate-4-o-image (fetched 2026-11-04):
// files_url optional (max 5); at least one of prompt|files_url required at run.
export const GPT4O_IMAGE_CAPABILITIES: ModelCapabilities = {
  inputs: [
    { role: "reference_images", accepts: ["image"], min: 0, max: 5, required: false,
      mapping: { kind: "field", field: "files_url" },
      doc: "0-5 reference images; run requires prompt or references." },
    promptContext("Text context feeding the prompt"),
  ],
  output: textOnlyOut("image", "Generated image asset."),
};

const TEXT_ONLY_AUDIO = (doc: string): ModelCapabilities => ({
  inputs: [promptContext(doc)],
  output: textOnlyOut("audio", "Generated audio asset."),
});

const LLM_CAPABILITIES: ModelCapabilities = {
  inputs: [promptContext("Upstream text/LLM context + own prompt")],
  output: textOnlyOut("text", "Generated text (feeds prompt_context and preview text cards)."),
};

// Image-capable LLM variant, grounded in current provider docs (fetched
// 2026-11-08): deepseek-v4-1-flash accepts mixed input_text + input_image
// parts in one user message on Kie's OpenAI Responses-compatible endpoint
// (https://docs.kie.ai/market/deepseek-v4-1-flash, https://kie.ai/deepseek-v4-1-Flash).
// Image rules per DeepSeek's vision guide (https://api-docs.deepseek.com/guides/vision.md):
// jpeg/png/gif/webp, images in user messages only, <=32MiB per image.
const LLM_IMAGE_CAPABILITIES: ModelCapabilities = {
  inputs: [
    { role: "images", accepts: ["image"], min: 0, max: 10, required: false,
      mapping: { kind: "field", field: "images" },
      doc: "Reference images the model can see (jpeg/png/webp/gif, <=32MiB each; provider documents up to 600 per request, app cap 10)." },
    promptContext("Upstream text/LLM context + own prompt"),
  ],
  output: textOnlyOut("text", "Generated text (feeds prompt_context and preview text cards)."),
};

const LLM_CAPS_BY_MODEL: Record<string, ModelCapabilities> = {
  "deepseek-v4-1-flash": LLM_IMAGE_CAPABILITIES,
};

// Per-model LLM contract: image input only where the provider documents it;
// every other chat model keeps the text-only contract (never a guessed port).
export function llmCapabilitiesFor(modelId: string): ModelCapabilities {
  return LLM_CAPS_BY_MODEL[modelId] ?? LLM_CAPABILITIES;
}

// ---- Local composition ----------------------------------------------------
// Supervisor admission contract: clips 1..32 (compose-supervisor MAX_INPUTS).
export const COMPOSE_CAPABILITIES: ModelCapabilities = {
  inputs: [
    { role: "clips", accepts: ["image", "video", "audio", "text"], min: 1, max: 32,
      required: true, ordered: true, mapping: { kind: "composeClips" },
      doc: "Ordered composition inputs: image/video nodes, voice/sfx/bgm audio, text cards, uploads, nested previews. Order = parameters.clipOrder, then stable incoming edge order." },
  ],
  output: { type: "resolvable", resolvesFrom: "latestRunAsset", candidates: ["video", "audio"],
    doc: "Composed asset: video mp4, or audio when no visual track. Resolves from the latest run's asset kind; unknown/non-connectable before that." },
};

// Per-model map. LLM models are enumerated explicitly in catalog.ts from
// CHAT_MODELS (no frontend name-pattern guessing).
export const MODEL_CAPABILITIES: Record<string, ModelCapabilities> = {
  "bytedance/seedance-2-5": SEEDANCE_CAPABILITIES,
  "grok-imagine-image-to-image": GROK_I2I_CAPABILITIES,
  "gpt-4o-image": GPT4O_IMAGE_CAPABILITIES,
  "elevenlabs/text-to-speech-turbo-2-5": TEXT_ONLY_AUDIO("Text to speak (<=5000 chars)"),
  "elevenlabs/sound-effect-v2": TEXT_ONLY_AUDIO("Effect description (<=5000 chars)"),
  "ai-music-api/generate": TEXT_ONLY_AUDIO("Text context (title fallback, style, lyrics)"),
  // ---- Flows-parity operation models (docs fetched live 2026-11-05) ----
  "topaz/image-upscale": {
    inputs: [
      { role: "source_image", accepts: ["image"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "image_url" },
        doc: "Image to upscale (jpeg/png/webp, <=10MB). https://docs.kie.ai/market/topaz/image-upscale" },
    ],
    output: { type: "image", doc: "Upscaled image; factor 2 or 4, output long side <=20000px (provider constraint)." },
  },
  "topaz/video-upscale": {
    inputs: [
      { role: "source_video", accepts: ["video"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Video to upscale (mp4/mov/mkv, <=50MB). https://docs.kie.ai/market/topaz/video-upscale" },
    ],
    output: { type: "video", doc: "Upscaled video; factor 1, 2 or 4." },
  },
  "volcengine/video-to-video-lip-sync": {
    inputs: [
      { role: "source_video", accepts: ["video"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Source video (mp4/mov/mkv <=500MB, 360p-1080p, 24-60fps, 1-30Mbps). https://docs.kie.ai/market/volcengine/video-to-video-lip-sync" },
      { role: "speech_audio", accepts: ["audio"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "audio_url" },
        doc: "Speech audio (mp3/wav/aac/m4a/ogg <=10MB, >1s, <=240s lite / <=210s basic)." },
    ],
    output: { type: "video", doc: "Lip-synced video (mode lite|basic)." },
  },
  "infinitalk/from-audio": {
    inputs: [
      { role: "source_image", accepts: ["image"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "image_url" },
        doc: "Portrait image (jpeg/png/webp <=10MB). https://docs.kie.ai/market/infinitalk/from-audio" },
      { role: "speech_audio", accepts: ["audio"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "audio_url" },
        doc: "Speech audio (mp3/wav/aac/m4a/ogg <=10MB, <=15s)." },
      promptContext("Prompt text (REQUIRED, <=5000 chars)"),
    ],
    output: { type: "video", doc: "Talking-photo video (480p|720p)." },
  },
  // nsfw_checker is never sent: provider default false (no additional filtering)
  // matches the owner's approved posture (user phonemsg-01M6HV7FFKCG0JAYV9BQY89CTA,
  // 2026-11-03: "We can turn off nsfw"), and the WAN API schema ignore-lists the
  // property anyway. reference_image stays gated: alpha is not verifiable from
  // probed metadata and the provider rejects alpha PNGs.
  "wan/2-7-videoedit": {
    inputs: [
      { role: "source_video", accepts: ["video"], min: 1, max: 1, required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Source video (mp4/mov <=100MB, 2-10s, 240-4096px, aspect 1:8-8:1). https://docs.kie.ai/market/wan/2-7-videoedit" },
      { role: "reference_image", enabled: false, disabledReason: "参照画像はアルファチャンネルを検証できないため現在利用できません。",
        accepts: ["image"], min: 0, max: 1, required: false,
        mapping: { kind: "field", field: "reference_image" },
        doc: "Optional reference image (jpeg/jpg/png no-alpha/webp, 240-8000px). Gated: alpha not verifiable from probed metadata." },
      promptContext("Edit instruction text (optional, <=5000 chars)"),
    ],
    output: { type: "video", doc: "Edited video (720p|1080p)." },
  },
  "local/ffmpeg-compose": COMPOSE_CAPABILITIES,
};
export const LLM_MODEL_CAPABILITIES = LLM_CAPABILITIES;

// Static nodes (no model id): text -> output "text", no inputs; upload ->
// output { type:"resolvable", resolvesFrom:"assetId", candidates:["image","video","audio"] },
// unknown/non-connectable until an asset is chosen.
export const UPLOAD_OUTPUT: ModelOutput = { type: "resolvable", resolvesFrom: "assetId",
  candidates: ["image", "video", "audio"], doc: "The chosen asset's kind." };
export const TEXT_OUTPUT: ModelOutput = { type: "text", doc: "Static text." };

// ---------------------------------------------------------------------------
// Role-keyed input resolution: binds DIRECT incoming edges to roles.
// An edge binds to edge.targetHandle when that role exists on the target
// model; otherwise legacy resolution applies (below). Each bound edge
// contributes at most one asset (current execution: one asset per generation
// node run; uploads reference one asset), so role asset count == bound
// media edge count today. If multi-asset runs ever ship, count ASSETS here.
// ---------------------------------------------------------------------------
export type RoleBinding = { role: string; edgeId: string; sourceNodeId: string };

// Deterministic LEGACY (handleless edge) resolution. Behavior-preserving for
// Seedance image edges (the pre-contract adapter sent 1 image -> first_frame,
// 2+ -> reference_image_urls): the graph-level rule is applied by the caller,
// which passes the legacy image-edge count.
export function legacyRoleFor(modelId: string, sourceType: WireType, legacyImageEdgeCount: number): string | null {
  const caps = MODEL_CAPABILITIES[modelId];
  if (!caps) return null;
  if (modelId === "bytedance/seedance-2-5") {
    // Only image references and text context were supported by the
    // pre-contract adapter. Handleless video/audio edges previously had NO
    // effect - they must NOT gain new meaning: null -> visibly invalid.
    if (sourceType === "image") return legacyImageEdgeCount === 1 ? "first_frame" : "reference_images";
    if (sourceType === "text") return "prompt_context";
    return null;
  }
  // Every other model has at most one role per accepted wire type.
  const matches = caps.inputs.filter((r) => r.accepts.includes(sourceType));
  return matches.length === 1 ? matches[0].role : null; // ambiguous -> null -> visibly invalid, never a guess
}

// ---------------------------------------------------------------------------
// PURE payload builder + validator for Seedance 2.5 (no DB, no network).
// roleAssets: role -> resolved asset URLs (execution resolves+signs; builder
// stays pure so the exact payload is offline-testable).
// ---------------------------------------------------------------------------
export type SeedanceBuild = { ok: true; mode: "frames" | "multimodal_reference" | "text_only"; input: Record<string, unknown> }
  | { ok: false; code: string; message: string };

export function buildSeedanceInput(args: {
  prompt: string;
  roleAssets: Partial<Record<"first_frame" | "last_frame" | "reference_images" | "reference_videos" | "reference_audios", string[]>>;
  resolution?: string; aspectRatio?: string; duration?: number; generateAudio?: boolean;
  outputFormat?: string; webSearch?: boolean; draft?: boolean;
}): SeedanceBuild {
  const r = args.roleAssets;
  // Closed validation: runtime input is JSON, TS types alone prove nothing.
  const KNOWN_ROLES = ["first_frame", "last_frame", "reference_images", "reference_videos", "reference_audios"];
  for (const k of Object.keys(r)) if (!KNOWN_ROLES.includes(k))
    return { ok: false, code: "unknown_role", message: `未知の入力ロールです: ${k}` };
  const RESOLUTIONS = ["480p", "720p", "1080p"];
  if (args.resolution !== undefined && !RESOLUTIONS.includes(args.resolution))
    return { ok: false, code: "resolution", message: "解像度は 480p / 720p / 1080p です。" };
  const ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9", "adaptive"];
  if (args.aspectRatio !== undefined && !ASPECTS.includes(args.aspectRatio))
    return { ok: false, code: "aspect_ratio", message: "アスペクト比の値が不正です。" };
  const frames = (r.first_frame?.length ? 1 : 0) + (r.last_frame?.length ? 1 : 0);
  const refs = (r.reference_images?.length ?? 0) + (r.reference_videos?.length ?? 0) + (r.reference_audios?.length ?? 0);
  // Official doc: frames scenario XOR multimodal-reference scenario; the
  // three reference types COMBINE FREELY (official example sends all three).
  if (frames > 0 && refs > 0) return { ok: false, code: "mode_conflict",
    message: "Seedance scenarios are mutually exclusive: first/last frames cannot be combined with reference images/videos/audios." };
  if ((r.last_frame?.length ?? 0) > 0 && !(r.first_frame?.length)) return { ok: false, code: "last_requires_first",
    message: "last_frame_url requires first_frame_url (provider rule)." };
  if ((r.first_frame?.length ?? 0) > 1) return { ok: false, code: "cap", message: "first_frame accepts exactly 1 image." };
  if ((r.last_frame?.length ?? 0) > 1) return { ok: false, code: "cap", message: "last_frame accepts exactly 1 image." };
  const caps: [string, number][] = [["reference_images", 30], ["reference_videos", 10], ["reference_audios", 10]];
  for (const [role, max] of caps) {
    const n = (r as Record<string, string[] | undefined>)[role]?.length ?? 0;
    if (n > max) return { ok: false, code: "cap", message: `${role} accepts at most ${max} assets (got ${n}).` };
  }
  if (!args.prompt.trim()) return { ok: false, code: "prompt_required", message: "プロンプトが空です。" };
  if (args.prompt.length > 20480) return { ok: false, code: "prompt_too_long", message: "プロンプトは20480文字までです。" };
  if (args.duration !== undefined && (!Number.isInteger(args.duration) || (args.duration !== -1 && (args.duration < 4 || args.duration > 30))))
    return { ok: false, code: "duration", message: "動画の尺は4〜30秒、または自動(-1)です。" };
  if (args.outputFormat !== undefined && !["mp4", "mov"].includes(args.outputFormat))
    return { ok: false, code: "output_format", message: "output_format は mp4 または mov です。" };
  if (args.draft && (args.resolution ?? "720p") !== "480p")
    return { ok: false, code: "draft_resolution", message: "ドラフトモードでは 480p のみ利用できます。" };
  const input: Record<string, unknown> = { prompt: args.prompt };
  if (args.resolution) input.resolution = args.resolution;
  if (args.aspectRatio) input.aspect_ratio = args.aspectRatio;
  if (args.duration !== undefined) input.duration = args.duration;
  if (typeof args.generateAudio === "boolean") input.generate_audio = args.generateAudio;
  if (args.outputFormat) input.output_format = args.outputFormat;
  if (typeof args.webSearch === "boolean") input.web_search = args.webSearch;
  if (typeof args.draft === "boolean") input.draft = args.draft;
  let mode: SeedanceBuild extends { ok: true; mode: infer M } ? M : never;
  if (frames > 0) {
    mode = "frames" as typeof mode;
    if (r.first_frame?.length) input.first_frame_url = r.first_frame[0];
    if (r.last_frame?.length) input.last_frame_url = r.last_frame[0];
  } else if (refs > 0) {
    mode = "multimodal_reference" as typeof mode;
    if (r.reference_images?.length) input.reference_image_urls = r.reference_images;
    if (r.reference_videos?.length) input.reference_video_urls = r.reference_videos;
    if (r.reference_audios?.length) input.reference_audio_urls = r.reference_audios;
  } else mode = "text_only" as typeof mode;
  return { ok: true, mode, input };
}
