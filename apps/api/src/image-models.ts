// Image models the chat agent may request through generate_image.
// Pure module (safe in workflow scope). Every field name, limit and enum below
// was read from the Kie API docs on 2026-11-03 (docs.kie.ai/market/...):
//  - nano-banana-pro: one model id; image_input (<=8), aspect_ratio, resolution, output_format
//  - grok-imagine-image-2-0: text-to-image and image-edit ids; image_urls (1-5) for edit
//  - gpt-image-2-5-{flare,sunburst}: text-to-image / image-to-image ids; input_urls (<=16)
// The public model id is the provider family name; the server picks the
// text-to-image or edit model id from whether references were supplied. A model
// never silently falls back to another one: unsupported input is rejected.
// Costs: Kie lists "from" prices; the real charge is the task's creditsConsumed.

export type ImageModelId = "nano-banana-pro" | "grok-imagine-image-2-0" | "grok-imagine-image-to-image" | "gpt-4o-image" | "gpt-image-2-5-flare" | "gpt-image-2-5-sunburst";

export type ImageRequest = {
  model: string;
  prompt: string;
  referenceCount: number;
  aspectRatio?: string;
  resolution?: string;
  outputFormat?: string;
};

type ImageModelDef = {
  id: ImageModelId;
  label: string;
  // Kie docs state no prompt limit for some models; undefined means none is enforced here.
  maxPrompt?: number;
  maxRefs: number;
  // True when the model only works with reference images (no text-only mode).
  refsRequired?: boolean;
  // Provider field name for the aspect ratio (default aspect_ratio).
  aspectKey?: "aspect_ratio" | "size";
  // Server-set provider input, never exposed to the model (e.g. safety options).
  fixedInput?: Record<string, unknown>;
  aspectRatios: readonly string[];
  aspectRequired: boolean;
  resolutions?: readonly string[];
  outputFormats?: readonly string[];
  // Kie model ids and the field that carries reference URLs.
  textModel: string;
  editModel: string;
  refField: "image_input" | "image_urls" | "input_urls" | "files_url";
  // editAspectRatios overrides aspectRatios for the edit model when they differ.
  editAspectRatios?: readonly string[];
  // Provider credits known from Kie's published price text, or null when only a
  // "from" (minimum) price is published.
  // null when Kie publishes no price we could verify.
  estimate: { providerCredits: number; exact: boolean; source: string } | null;
};

const GPT_RATIOS = ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "27:16", "16:27", "9:8", "8:9"] as const;
const GPT_1K_ONLY = new Set(["27:16", "16:27", "9:8", "8:9"]);

export const IMAGE_MODELS: readonly ImageModelDef[] = [
  {
    id: "nano-banana-pro", label: "Nano Banana Pro", maxPrompt: 20000, maxRefs: 8,
    aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "auto"], aspectRequired: false,
    resolutions: ["1K", "2K", "4K"], outputFormats: ["png", "jpg"],
    textModel: "nano-banana-pro", editModel: "nano-banana-pro", refField: "image_input",
    estimate: { providerCredits: 18, exact: false, source: "https://kie.ai/nano-banana-pro (1K-2K $0.09, 4K $0.12 per image)" },
  },
  {
    id: "grok-imagine-image-2-0", label: "Grok Imagine Image 2.0", maxPrompt: 8000, maxRefs: 5,
    aspectRatios: ["1:1", "2:3", "3:2", "16:9", "9:16"], editAspectRatios: ["1:1", "2:3", "3:2", "16:9", "9:16", "auto"], aspectRequired: true,
    textModel: "grok-imagine-image-2-0/text-to-image", editModel: "grok-imagine-image-2-0/image-edit", refField: "image_urls",
    estimate: { providerCredits: 4, exact: true, source: "https://kie.ai/grok-imagine-image-2 (4 credits per image)" },
  },
  {
    // Older Grok Imagine: grok-imagine/image-to-image. Reference-only; no aspect ratio, resolution or format fields.
    // Docs: https://docs.kie.ai/market/grok-imagine/image-to-image. No price found: never borrow the 2.0 price.
    id: "grok-imagine-image-to-image", label: "Grok Imagine Image-to-Image", maxPrompt: 390000, maxRefs: 5, refsRequired: true,
    aspectRatios: [], aspectRequired: false,
    textModel: "grok-imagine/image-to-image", editModel: "grok-imagine/image-to-image", refField: "image_urls",
    fixedInput: { nsfw_checker: true },
    estimate: null,
  },
  {
    // GPT-4o image on Kie: model 4o-image-api, same createTask/recordInfo flow, reference field files_url (<=5),
    // required "size" (1:1, 3:2, 2:3). Docs: https://docs.kie.ai/4o-image-api/generate-4-o-image. Not GPT Image 2.5.
    id: "gpt-4o-image", label: "GPT-4o Image", maxRefs: 5,
    aspectRatios: ["1:1", "3:2", "2:3"], aspectRequired: true, aspectKey: "size",
    textModel: "4o-image-api", editModel: "4o-image-api", refField: "files_url",
    estimate: { providerCredits: 6, exact: false, source: "https://kie.ai/pricing (OpenAI 4o image: from 6 credits per image)" },
  },
  {
    id: "gpt-image-2-5-flare", label: "GPT Image 2.5 Flare", maxPrompt: 20000, maxRefs: 16,
    aspectRatios: GPT_RATIOS, aspectRequired: false, resolutions: ["1K", "2K", "4K"],
    textModel: "gpt-image-2-5-flare-text-to-image", editModel: "gpt-image-2-5-flare-image-to-image", refField: "input_urls",
    estimate: { providerCredits: 6, exact: false, source: "https://kie.ai/pricing (from 6 credits per image)" },
  },
  {
    id: "gpt-image-2-5-sunburst", label: "GPT Image 2.5 Sunburst", maxPrompt: 20000, maxRefs: 16,
    aspectRatios: GPT_RATIOS, aspectRequired: false, resolutions: ["1K", "2K", "4K"],
    textModel: "gpt-image-2-5-sunburst-text-to-image", editModel: "gpt-image-2-5-sunburst-image-to-image", refField: "input_urls",
    estimate: { providerCredits: 6, exact: false, source: "https://kie.ai/pricing (from 6 credits per image)" },
  },
];

export const IMAGE_MODEL_IDS = IMAGE_MODELS.map((m) => m.id) as [ImageModelId, ...ImageModelId[]];
export function imageModelDef(id: string) { return IMAGE_MODELS.find((m) => m.id === id); }

export type ImageValidation =
  | { ok: true; def: ImageModelDef; kieModel: string; edit: boolean }
  | { ok: false; error: string };

// Validates one request against the model's verified schema. Never substitutes
// a model or drops an unsupported setting.
export function validateImageRequest(r: ImageRequest): ImageValidation {
  const def = imageModelDef(r.model);
  if (!def) return { ok: false, error: `未対応のモデルです: ${r.model}（利用可能: ${IMAGE_MODEL_IDS.join(", ")}）` };
  const prompt = (r.prompt ?? "").trim();
  if (!prompt) return { ok: false, error: "プロンプトが空です" };
  if (def.maxPrompt && prompt.length > def.maxPrompt) return { ok: false, error: `${def.label} のプロンプトは${def.maxPrompt}文字までです（現在${prompt.length}文字）` };
  if (r.referenceCount > def.maxRefs) return { ok: false, error: `${def.label} の参照画像は最大${def.maxRefs}枚です（指定${r.referenceCount}枚）` };
  const edit = r.referenceCount > 0;
  if (def.refsRequired && !edit) return { ok: false, error: `${def.label} は参照画像が必須です（1〜${def.maxRefs}枚）。参照画像なしで作る場合は別のモデルを選んでください` };
  const ratios = edit && def.editAspectRatios ? def.editAspectRatios : def.aspectRatios;
  if (r.aspectRatio && ratios.length === 0) return { ok: false, error: `${def.label} はアスペクト比の指定に対応していません` };
  if (def.aspectRequired && !r.aspectRatio) return { ok: false, error: `${def.label} ではアスペクト比の指定が必須です（${ratios.join(", ")}）` };
  if (r.aspectRatio && !ratios.includes(r.aspectRatio)) return { ok: false, error: `${def.label} は ${r.aspectRatio} に対応していません（${ratios.join(", ")}）` };
  if (r.resolution) {
    if (!def.resolutions) return { ok: false, error: `${def.label} は解像度の指定に対応していません` };
    if (!def.resolutions.includes(r.resolution)) return { ok: false, error: `${def.label} は解像度 ${r.resolution} に対応していません（${def.resolutions.join(", ")}）` };
    if ((def.id === "gpt-image-2-5-flare" || def.id === "gpt-image-2-5-sunburst") && r.resolution !== "1K" && r.aspectRatio && GPT_1K_ONLY.has(r.aspectRatio)) {
      return { ok: false, error: `アスペクト比 ${r.aspectRatio} は 1K のみ対応です` };
    }
  }
  if (r.outputFormat) {
    if (!def.outputFormats) return { ok: false, error: `${def.label} は出力形式の指定に対応していません` };
    if (!def.outputFormats.includes(r.outputFormat)) return { ok: false, error: `${def.label} は出力形式 ${r.outputFormat} に対応していません（${def.outputFormats.join(", ")}）` };
  }
  return { ok: true, def, kieModel: edit ? def.editModel : def.textModel, edit };
}

// Builds the exact Kie createTask body. Reference URLs go in the model's own field.
export function buildImageTask(r: ImageRequest, refUrls: string[]): { model: string; input: Record<string, unknown> } {
  const v = validateImageRequest({ ...r, referenceCount: refUrls.length });
  if (!v.ok) throw new Error(v.error);
  const input: Record<string, unknown> = { prompt: r.prompt.trim() };
  if (refUrls.length) input[v.def.refField] = refUrls;
  if (r.aspectRatio) input[v.def.aspectKey ?? "aspect_ratio"] = r.aspectRatio;
  if (v.def.fixedInput) Object.assign(input, v.def.fixedInput);
  if (r.resolution) input.resolution = r.resolution;
  if (r.outputFormat) input.output_format = r.outputFormat;
  return { model: v.kieModel, input };
}

// Provider credits to show before the user starts; label tells whether this is
// a lower bound ("from") or a published fixed price.
export function imageEstimate(r: ImageRequest): { providerCredits: number; exact: boolean; source: string } | null {
  const def = imageModelDef(r.model);
  if (!def) return null;
  if (def.estimate && def.id === "nano-banana-pro" && r.resolution === "4K") return { providerCredits: 24, exact: false, source: def.estimate.source };
  return def.estimate;
}

// Default priority, stated by the user: with reference images the older Grok,
// without references GPT-4o. The other models are alternatives with no ranking.
export const IMAGE_MODEL_PRIORITY = {
  withReferences: ["grok-imagine-image-to-image"] as ImageModelId[],
  withoutReferences: ["gpt-4o-image"] as ImageModelId[],
};

const MODEL_NOTES: Partial<Record<ImageModelId, string>> = {
  "grok-imagine-image-to-image": "プロンプトでは参照画像を「@image1 」「@image2 」のように指せる（@の後ろの番号、末尾に半角スペース）。",
};

// list_image_models output. Built from the same registry validateImageRequest uses,
// so the listing cannot drift from what the server accepts. No prices or billing.
export function listImageModels() {
  const ids = IMAGE_MODELS.map((m) => m.id);
  return {
    models: IMAGE_MODELS.map((m) => ({
      model: m.id,
      label: m.label,
      referenceImages: m.refsRequired ? { required: true, min: 1, max: m.maxRefs } : { required: false, max: m.maxRefs },
      canGenerateWithoutReferences: !m.refsRequired,
      aspectRatio: m.aspectRatios.length ? { values: m.aspectRatios, required: m.aspectRequired, ...(m.editAspectRatios ? { valuesWithReferences: m.editAspectRatios } : {}) } : "指定不可",
      resolution: m.resolutions ?? "指定不可",
      outputFormat: m.outputFormats ?? "指定不可",
      maxPromptChars: m.maxPrompt ?? "上限の公表なし",
      ...(MODEL_NOTES[m.id] ? { note: MODEL_NOTES[m.id] } : {}),
    })),
    defaultPriority: {
      withReferenceImages: IMAGE_MODEL_PRIORITY.withReferences,
      withoutReferenceImages: IMAGE_MODEL_PRIORITY.withoutReferences,
      others: ids.filter((id) => ![...IMAGE_MODEL_PRIORITY.withReferences, ...IMAGE_MODEL_PRIORITY.withoutReferences].includes(id)),
      note: "既定の優先順位は参照画像の有無で決まる。others は順位なしの代替で、用途に合うときやユーザーが指定したときに使う。失敗しても別モデルで自動的にやり直さない。",
    },
  };
}
