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

export type NodeKind = "image" | "video" | "voice" | "sfx" | "bgm" | "text" | "llm" | "upload" | "preview";
export type ExecutionMode = "kie-task" | "kie-chat" | "none";

export type StudioModel = {
  id: string;
  label: string;
  kind: NodeKind;
  executable: boolean;
  disabledReason?: string;
  execution: ExecutionMode;
  parameters: Record<string, unknown>;
  estimateProviderCredits?: (parameters: Record<string, unknown>, prompt: string) => { providerCredits: number; exact: boolean; source: string } | null;
};

const SEEDANCE_RATES: Record<string, number> = { "480p": 28, "720p": 63, "1080p": 158 }; // provider credits / second (existing server config)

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
  ...IMAGE_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    kind: "image" as const,
    executable: true,
    execution: "kie-task" as const,
    parameters: imageParameters(m.id),
    estimateProviderCredits: () => imageEstimate({ model: m.id, prompt: "-", referenceCount: 0 }),
  })),
  {
    id: "bytedance/seedance-2-5",
    label: "Seedance 2.5",
    kind: "video" as const,
    executable: true,
    execution: "kie-task" as const,
    parameters: {
      prompt: { maxChars: 20480 },
      resolution: { values: ["480p", "720p", "1080p"], default: "720p" },
      aspectRatio: { values: ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9", "adaptive"], default: "adaptive" },
      duration: { min: 4, max: 30, auto: -1, default: 5 },
      generateAudio: { default: true },
      referenceImages: { required: false, max: 30 },
    },
    estimateProviderCredits: (p: Record<string, unknown>) => {
      const duration = Number(p.duration ?? 5); // p is normalized: unset duration is 5 here AND in the provider payload
      if (!Number.isFinite(duration) || duration <= 0) return null; // -1 = model-chosen duration: no honest estimate
      const resolution = String(p.resolution ?? "720p");
      const rate = SEEDANCE_RATES[resolution] ?? SEEDANCE_RATES["720p"];
      return { providerCredits: rate * duration, exact: false, source: "existing per-second server rate config; kie.ai/pricing lists Seedance 2.5 from 17 credits/s (2026-11-04)" };
    },
  },
  {
    id: "elevenlabs/text-to-speech-turbo-2-5",
    label: "ElevenLabs TTS Turbo 2.5",
    kind: "voice" as const,
    executable: true,
    execution: "kie-task" as const,
    parameters: {
      text: { maxChars: 5000 },
      voice: { type: "string", required: true, doc: "https://docs.kie.ai/market/elevenlabs/text-to-speech-turbo-2-5" },
    },
    estimateProviderCredits: () => null, // no verified price yet
  },
  {
    id: "elevenlabs/sound-effect-v2",
    label: "ElevenLabs Sound Effect V2",
    kind: "sfx" as const,
    executable: true,
    execution: "kie-task" as const,
    parameters: {
      text: { maxChars: 5000 },
      loop: { type: "boolean", default: false },
      durationSeconds: { min: 0.5, max: 22, step: 0.1, doc: "omitted = model chooses from prompt" },
      promptInfluence: { min: 0, max: 1, step: 0.01, default: 0.3 },
      outputFormat: { values: ["mp3_22050_32","mp3_44100_32","mp3_44100_64","mp3_44100_96","mp3_44100_128","mp3_44100_192","pcm_8000","pcm_16000","pcm_22050","pcm_24000","pcm_44100","pcm_48000","ulaw_8000","alaw_8000","opus_48000_32","opus_48000_64","opus_48000_96","opus_48000_128","opus_48000_192"], default: "mp3_44100_128" },
    },
    estimateProviderCredits: (_p: Record<string, unknown>, prompt: string) => {
      // kie.ai/pricing (read 2026-11-04): "Elevenlabs Text to Speech from 6 credits per 1,000 characters"
      const chars = (prompt ?? "").length;
      if (!chars) return null;
      return { providerCredits: 6 * Math.ceil(chars / 1000), exact: false, source: "https://kie.ai/pricing (Elevenlabs Text to Speech: from 6 credits per 1,000 characters)" };
    },
  },
  {
    id: "ai-music-api/generate",
    label: "Suno Music (BGM)",
    kind: "bgm" as const,
    executable: true,
    execution: "kie-task" as const,
    parameters: {
      sunoModel: { values: ["V6", "V6_MINI", "V6_WILD"], default: "V6", doc: "V4/V5 discontinued per current KIE docs" },
      instrumental: { type: "boolean", default: true },
      title: { maxChars: 80, required: true },
      style: { maxChars: 1000 },
      lyrics: { maxChars: 5000 },
      duration: { min: 10, max: 360, doc: "seconds; omitted = model chooses" },
      negativeTags: { maxChars: 1000 },
    },
    estimateProviderCredits: () => ({ providerCredits: 0.4, exact: false, source: "https://kie.ai/pricing (Suno: from 0.4 credits per request, varies by model - 2026-11-04)" }), // lower bound only
  },
  ...CHAT_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    kind: "llm" as const,
    executable: m.endpoint.includes("/openai/"), // codex endpoint shape unverified without AI SDK: fail closed
    disabledReason: m.endpoint.includes("/openai/") ? undefined : "このエンドポイント形式は未検証のため無効です",
    execution: "kie-chat" as const,
    parameters: { prompt: { maxChars: 20000 } },
    estimateProviderCredits: () => null as null, // kie.ai/pricing publishes per-M-token rates (e.g. DeepSeek V4.1 Flash from 0.5), but pre-run token usage is unknowable: no honest estimate, settle stays pending_usage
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
  { kind: "preview", label: "合成プレビュー", role: "utility", executable: false },
];

export function studioModel(id: string) { return STUDIO_MODELS.find((m) => m.id === id); }
export function nodeTypeDef(kind: string) { return NODE_TYPES.find((t) => t.kind === kind); }

export function studioCatalog() {
  return {
    models: STUDIO_MODELS.map((m) => ({
      id: m.id, label: m.label, kind: m.kind, executable: m.executable,
      ...(m.disabledReason ? { disabledReason: m.disabledReason } : {}),
      parameters: m.parameters,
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
