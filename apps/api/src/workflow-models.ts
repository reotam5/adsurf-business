// Model catalog for the three generation workflows (character sheet, prop sheet, video scenes).
// Every input shape below was verified against Kie.ai model schemas/docs (2026-11-02):
//  - 4o-image-api: POST /api/v1/jobs/createTask input {prompt, files_url (<=5), size 1:1|3:2|2:3}
//  - nano-banana-pro: input {prompt, image_input (<=8), aspect_ratio, resolution 1K|2K|4K, output_format}
//  - grok-imagine-image-2-0/image-edit: input {prompt, image_urls (1-5), aspect_ratio}
//  - bytedance/seedance-2-mini: 480p|720p, 4-15s
//  - bytedance/seedance-2: 480p|720p|1080p|4k, 4-15s
//  - bytedance/seedance-2-5: 480p|720p|1080p, 4-30s, draft flag
// LLM for prompt writing: gpt-6-luna (Kie Responses API).

export type WorkflowImageModelId = "4o-image-api" | "nano-banana-pro" | "grok-imagine-image-2-0/image-edit";
export type WorkflowVideoModelId = "bytedance/seedance-2-mini" | "bytedance/seedance-2" | "bytedance/seedance-2-5";
export const WORKFLOW_LLM_MODEL = "gpt-6-luna" as const;

export interface ImageModelConfig {
  size?: string;         // 4o: "1:1" | "3:2" | "2:3"
  aspectRatio?: string;  // nano banana pro / grok
  resolution?: string;   // nano banana pro: "1K" | "2K" | "4K"
  outputFormat?: string; // nano banana pro: "png" | "jpg"
}
export interface VideoModelConfig {
  resolution?: string;
  aspectRatio?: string;
  duration?: number;     // seconds
  generateAudio?: boolean;
  draft?: boolean;       // seedance-2-5 only
}

export interface WorkflowImageModel {
  id: WorkflowImageModelId;
  label: string;
  maxRefs: number;
  supports16x9: boolean;
  sizes?: string[];
  aspectRatios?: string[];
  resolutions?: string[];
  outputFormats?: string[];
  defaults: ImageModelConfig;
}

export interface WorkflowVideoModel {
  id: WorkflowVideoModelId;
  label: string;
  maxRefs: number;
  resolutions: string[];
  aspectRatios: string[];
  minDuration: number;
  maxDuration: number;
  supportsDraft: boolean;
  defaults: VideoModelConfig;
}

const RATIOS = ["1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"];

export const WORKFLOW_IMAGE_MODELS: WorkflowImageModel[] = [
  {
    id: "nano-banana-pro",
    label: "Nano Banana Pro",
    maxRefs: 8,
    supports16x9: true,
    aspectRatios: RATIOS,
    resolutions: ["1K","2K","4K"],
    outputFormats: ["png","jpg"],
    defaults: { aspectRatio: "16:9", resolution: "2K", outputFormat: "png" },
  },
  {
    id: "4o-image-api",
    label: "GPT Image (4o)",
    maxRefs: 5,
    supports16x9: false, // 4o offers only 1:1 | 3:2 | 2:3; 3:2 is the closest to 16:9 sheets
    sizes: ["1:1","3:2","2:3"],
    defaults: { size: "3:2" },
  },
  {
    id: "grok-imagine-image-2-0/image-edit",
    label: "Grok Imagine 2.0",
    maxRefs: 5,
    supports16x9: true,
    aspectRatios: RATIOS,
    defaults: { aspectRatio: "16:9" },
  },
];

export const WORKFLOW_VIDEO_MODELS: WorkflowVideoModel[] = [
  {
    id: "bytedance/seedance-2-5",
    label: "Seedance 2.5",
    maxRefs: 9, // 2.0-class cap 9 refs / 15s; 2.5 allows up to 50 refs / 30s per Shotcaller notes - conservative default below
    resolutions: ["480p","720p","1080p"],
    aspectRatios: ["16:9","9:16","1:1","4:3","3:4","21:9"],
    minDuration: 4,
    maxDuration: 30,
    supportsDraft: true,
    defaults: { resolution: "480p", aspectRatio: "9:16", duration: 10, generateAudio: true, draft: false },
  },
  {
    id: "bytedance/seedance-2",
    label: "Seedance 2.0",
    maxRefs: 9,
    resolutions: ["480p","720p","1080p","4k"],
    aspectRatios: ["16:9","9:16","1:1","4:3","3:4","21:9"],
    minDuration: 4,
    maxDuration: 15,
    supportsDraft: false,
    defaults: { resolution: "480p", aspectRatio: "9:16", duration: 10, generateAudio: true },
  },
  {
    id: "bytedance/seedance-2-mini",
    label: "Seedance 2.0 mini",
    maxRefs: 9,
    resolutions: ["480p","720p"],
    aspectRatios: ["16:9","9:16","1:1","4:3","3:4","21:9"],
    minDuration: 4,
    maxDuration: 15,
    supportsDraft: false,
    defaults: { resolution: "480p", aspectRatio: "9:16", duration: 10, generateAudio: true },
  },
];

export function imageModel(id: string): WorkflowImageModel | undefined {
  return WORKFLOW_IMAGE_MODELS.find((m) => m.id === id);
}
export function videoModel(id: string): WorkflowVideoModel | undefined {
  return WORKFLOW_VIDEO_MODELS.find((m) => m.id === id);
}

// Build the exact Kie createTask `input` object for an image model.
export function buildImageInput(modelId: WorkflowImageModelId, prompt: string, refUrls: string[], cfg: ImageModelConfig): Record<string, unknown> {
  const m = imageModel(modelId);
  if (!m) throw new Error(`unknown image model: ${modelId}`);
  if (refUrls.length > m.maxRefs) throw new Error(`${m.label} accepts at most ${m.maxRefs} reference images`);
  if (modelId === "4o-image-api") {
    return { prompt, files_url: refUrls, size: cfg.size ?? m.defaults.size };
  }
  if (modelId === "nano-banana-pro") {
    return {
      prompt,
      image_input: refUrls,
      aspect_ratio: cfg.aspectRatio ?? m.defaults.aspectRatio,
      resolution: cfg.resolution ?? m.defaults.resolution,
      output_format: cfg.outputFormat ?? m.defaults.outputFormat,
    };
  }
  // grok-imagine-image-2-0/image-edit
  return { prompt, image_urls: refUrls, aspect_ratio: cfg.aspectRatio ?? m.defaults.aspectRatio };
}

// Build the exact Kie createTask `input` object for a video model.
export function buildVideoInput(modelId: WorkflowVideoModelId, prompt: string, refUrls: string[], cfg: VideoModelConfig): Record<string, unknown> {
  const m = videoModel(modelId);
  if (!m) throw new Error(`unknown video model: ${modelId}`);
  if (refUrls.length > m.maxRefs) throw new Error(`${m.label} accepts at most ${m.maxRefs} reference images`);
  const duration = Math.min(Math.max(cfg.duration ?? m.defaults.duration ?? 10, m.minDuration), m.maxDuration);
  const input: Record<string, unknown> = {
    prompt,
    reference_image_urls: refUrls,
    resolution: cfg.resolution ?? m.defaults.resolution,
    aspect_ratio: cfg.aspectRatio ?? m.defaults.aspectRatio,
    duration,
    generate_audio: cfg.generateAudio ?? m.defaults.generateAudio ?? true,
  };
  if (m.supportsDraft) input.draft = cfg.draft ?? false;
  return input;
}

// ---------------------------------------------------------------------------
// Provider (Kie) credit rates per configuration, transcribed from each model's
// pricing card on kie.ai on 2026-11-02 ("no video input" rates - our workflows
// send text + reference images only):
//   seedance-2-5:  480p 28, 720p 63, 1080p 158 credits/s  (matches prod rate card)
//   seedance-2:    480p 19, 720p 41, 1080p 102, 4k 208 credits/s
//   seedance-2-mini: 480p 3.8, 720p 8.2 credits/s
//   4o-image-api:  6 credits/image (flat, all sizes)
//   nano-banana-pro: 18 credits (1K/2K), 24 credits (4K) per image
//                    (a temporary promo card shows 8/14; list rates are used for
//                    estimates and the actual charge settles from creditsConsumed)
//   grok-imagine-image-2-0/image-edit: 4 credits/image
//   gpt-6-luna: 6 credits/1M input tokens, 30 credits/1M output tokens
// Estimates use the production billing formula; actual charges settle from the
// provider's creditsConsumed at task completion (reserve-then-settle, same as
// the existing ad-video pipeline).
export const WORKFLOW_PRICE_CARD_VERSION = "workflow-2026-11-v1";

const VIDEO_PROVIDER_CREDITS_PER_SEC: Record<WorkflowVideoModelId, Record<string, number>> = {
  "bytedance/seedance-2-5": { "480p": 28, "720p": 63, "1080p": 158 },
  "bytedance/seedance-2": { "480p": 19, "720p": 41, "1080p": 102, "4k": 208 },
  "bytedance/seedance-2-mini": { "480p": 3.8, "720p": 8.2 },
};

export function estimateImageProviderCredits(modelId: WorkflowImageModelId, cfg: ImageModelConfig): number {
  if (modelId === "4o-image-api") return 6;
  if (modelId === "nano-banana-pro") return (cfg.resolution ?? "2K") === "4K" ? 24 : 18;
  return 4; // grok-imagine-image-2-0/image-edit
}

export function estimateVideoProviderCredits(modelId: WorkflowVideoModelId, cfg: VideoModelConfig): number {
  const m = videoModel(modelId);
  if (!m) throw new Error(`unknown video model: ${modelId}`);
  const resolution = cfg.resolution ?? m.defaults.resolution ?? "480p";
  const rate = VIDEO_PROVIDER_CREDITS_PER_SEC[modelId][resolution];
  if (!rate) throw new Error(`${m.label} has no verified rate for ${resolution}`);
  const duration = Math.min(Math.max(cfg.duration ?? m.defaults.duration ?? 10, m.minDuration), m.maxDuration);
  return rate * duration;
}

// Flat reserve for one gpt-6-luna prompt-writing call (in provider credits).
// ~10-60k tokens in/out at 6/30 credits per 1M tokens; 2 credits is a generous cap.
export const WORKFLOW_LLM_RESERVE_PROVIDER_CREDITS = 2;

// Production billing formula (server.ts costRate / worker.ts billedAppCredits).
export function workflowBilledAppCredits(providerCredits: number): number {
  const kieCreditUsd = Number(process.env.KIE_CREDIT_USD ?? 0.005);
  const usdToJpy = Number(process.env.USD_TO_JPY_RATE ?? 180);
  const creditYen = Number(process.env.APP_CREDIT_YEN ?? 0.5);
  const margin = Number(process.env.COST_MARGIN_MULTIPLIER ?? 2.5);
  return Math.ceil(providerCredits * kieCreditUsd * usdToJpy / creditYen * margin - 1e-9);
}
