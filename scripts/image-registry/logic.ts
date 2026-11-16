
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
  if (def.disabledReason) return { ok: false, error: `${def.label} は現在有効化されていません（${def.disabledReason}）` };
  const prompt = (r.prompt ?? "").trim();
  if (!prompt) return { ok: false, error: "プロンプトが空です" };
  if (def.maxPrompt && prompt.length > def.maxPrompt) return { ok: false, error: `${def.label} のプロンプトは${def.maxPrompt}文字までです（現在${prompt.length}文字）` };
  if (def.minPrompt && prompt.length < def.minPrompt) return { ok: false, error: `${def.label} のプロンプトは${def.minPrompt}文字以上必要です（現在${prompt.length}文字）` };
  if (r.referenceCount > def.maxRefs) return { ok: false, error: `${def.label} の参照画像は最大${def.maxRefs}枚です（指定${r.referenceCount}枚）` };
  // Extra reference roles (mask / dual base-image): required roles must be
  // bound, counts capped. Never silently proceed without a required mask.
  for (const er of def.extraRefRoles ?? []) {
    const c = r.roleCounts?.[er.role] ?? 0;
    if (er.required && c < er.min) return { ok: false, error: `${def.label} には${er.label}が必要です（接続してください）` };
    if (c > er.max) return { ok: false, error: `${def.label} の${er.label}は最大${er.max}枚です（指定${c}枚）` };
  }
  const edit = r.referenceCount > 0;
  if (def.refsRequired && !edit) return { ok: false, error: `${def.label} は参照画像が必須です（1〜${def.maxRefs}枚）。参照画像なしで作る場合は別のモデルを選んでください` };
  const ratios = edit && def.editAspectRatios ? def.editAspectRatios : def.aspectRatios ?? [];
  if (r.aspectRatio && ratios.length === 0) return { ok: false, error: `${def.label} はアスペクト比の指定に対応していません` };
  if (def.aspectRequired && !r.aspectRatio) return { ok: false, error: `${def.label} ではアスペクト比の指定が必須です（${ratios.join(", ")}）` };
  if (edit && def.editAspectRequired && !r.aspectRatio) return { ok: false, error: `${def.label} の編集モードではアスペクト比の指定が必須です（${ratios.join(", ")}）` };
  if (r.aspectRatio && !ratios.includes(r.aspectRatio)) return { ok: false, error: `${def.label} は ${r.aspectRatio} に対応していません（${ratios.join(", ")}）` };
  if (r.resolution) {
    if (!def.resolutions) return { ok: false, error: `${def.label} は解像度の指定に対応していません` };
    const resolutions = edit && def.editResolutions ? def.editResolutions : def.resolutions;
    if (!resolutions.includes(r.resolution)) return { ok: false, error: `${def.label} は解像度 ${r.resolution} に対応していません（${resolutions.join(", ")}）` };
  }
  if (def.resolutionRequired && !r.resolution) return { ok: false, error: `${def.label} では解像度の指定が必須です（${(def.resolutions ?? []).join(", ")}）` };
  if (r.quality) {
    const qualities = edit && def.editQualities ? def.editQualities : def.qualities;
    if (!qualities) return { ok: false, error: `${def.label} は品質の指定に対応していません` };
    if (!qualities.includes(r.quality)) return { ok: false, error: `${def.label} は品質 ${r.quality} に対応していません（${qualities.join(", ")}）` };
  }
  if (def.qualityRequired && !r.quality) return { ok: false, error: `${def.label} では品質の指定が必須です（${(def.qualities ?? []).join(", ")}）` };
  if (r.numImages !== undefined) {
    if (!def.numImages) return { ok: false, error: `${def.label} は生成枚数の指定に対応していません` };
    if (!Number.isInteger(r.numImages) || r.numImages < def.numImages.min || r.numImages > def.numImages.max)
      return { ok: false, error: `${def.label} の生成枚数は${def.numImages.min}〜${def.numImages.max}枚です（指定${r.numImages}枚）` };
  }
  if (r.outputFormat) {
    const formats = edit && def.editOutputFormats ? def.editOutputFormats : def.outputFormats;
    if (!formats) return { ok: false, error: `${def.label} は出力形式の指定に対応していません` };
    if (!formats.includes(r.outputFormat)) return { ok: false, error: `${def.label} は出力形式 ${r.outputFormat} に対応していません（${formats.join(", ")}）` };
  }
  if (r.advanced) {
    for (const [key, value] of Object.entries(r.advanced)) {
      const spec = (def.advanced ?? []).find((a) => a.key === key);
      if (!spec) return { ok: false, error: `${def.label} は設定 ${key} に対応していません` };
      if (spec.textOnly && edit) return { ok: false, error: `${def.label} の ${key} は参照画像なしの場合のみ使用できます` };
      if (spec.editOnly && !edit) return { ok: false, error: `${def.label} の ${key} は参照画像がある場合のみ使用できます` };
      // Strict types (mock review): no coercion - a crafted [5] or "5" must not
      // silently become 5. The editor UI already sends exact types (number
      // inputs store Number(), enums/strings store strings, booleans booleans).
      if (spec.type === "enum" && (typeof value !== "string" || !(spec.values ?? []).includes(value)))
        return { ok: false, error: `${def.label} の ${key} は ${(spec.values ?? []).join(", ")} のいずれかです（指定: ${String(value)}）` };
      if (spec.type === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, error: `${def.label} の ${key} は数値で指定してください` };
        if (spec.min !== undefined && value < spec.min) return { ok: false, error: `${def.label} の ${key} は${spec.min}以上です` };
        if (spec.max !== undefined && value > spec.max) return { ok: false, error: `${def.label} の ${key} は${spec.max}以下です` };
      }
      if (spec.type === "boolean" && typeof value !== "boolean")
        return { ok: false, error: `${def.label} の ${key} はオン/オフで指定してください` };
      if (spec.type === "string" && (typeof value !== "string" || (spec.maxChars !== undefined && value.length > spec.maxChars)))
        return { ok: false, error: typeof value === "string" ? `${def.label} の ${key} は${spec.maxChars}文字までです` : `${def.label} の ${key} は文字列で指定してください` };
    }
  }
  return { ok: true, def, kieModel: edit ? def.editModel : def.textModel, edit };
}

// Builds the exact Kie createTask body. Reference URLs go in the model's own field.
export function buildImageTask(r: ImageRequest, refUrls: string[], extraRoleUrls?: Record<string, string[]>): { model: string; input: Record<string, unknown> } {
  const roleCounts = Object.fromEntries(Object.entries(extraRoleUrls ?? {}).map(([k, u]) => [k, u.length]));
  const v = validateImageRequest({ ...r, referenceCount: refUrls.length, roleCounts });
  if (!v.ok) throw new Error(v.error);
  const input: Record<string, unknown> = { prompt: r.prompt.trim() };
  if (refUrls.length && v.def.refField) input[v.def.refField] = v.def.refSingle ? refUrls[0] : refUrls;
  for (const er of v.def.extraRefRoles ?? []) {
    const urls = extraRoleUrls?.[er.role] ?? [];
    if (urls.length) input[er.field] = er.single ? urls[0] : urls;
    else if (er.required) throw new Error(`${v.def.label} には${er.label}が必要です（接続してください）`);
  }
  if (r.aspectRatio) input[v.def.aspectKey ?? "aspect_ratio"] = r.aspectRatio;
  if (v.def.fixedInput) Object.assign(input, v.def.fixedInput);
  if (r.resolution) input[v.def.resolutionKey ?? "resolution"] = r.resolution;
  if (r.outputFormat) input.output_format = r.outputFormat;
  if (r.quality) input.quality = r.quality;
  // The def default is always sent when set: provider defaults can multiply the
  // bill (Wan n defaults to 4), so "unset" must mean the documented def default.
  if (v.def.numImages) input[v.def.numImages.key] = r.numImages ?? v.def.numImages.default ?? v.def.numImages.min;
  if (r.advanced) {
    for (const spec of v.def.advanced ?? []) {
      const val = r.advanced[spec.key];
      if (val === undefined || val === "") continue;
      input[spec.key] = spec.type === "number" ? Number(val) : val;
    }
  }
  return { model: v.kieModel, input };
}

// Declarative pricing -> estimate. Resolution/quality defaults apply when the
// provider auto-picks one (the quote must match what the run will bill).
export function priceImage(def: ImageModelDef, opts: { resolution?: string; quality?: string; size?: string; referenceCount: number }): { providerCredits: number; exact: boolean; source: string; basis?: string } | null {
  const p = def.pricing;
  if (!p) return null;
  let credits: number | null = null;
  if (p.kind === "flat") credits = p.flat ?? null;
  else if (p.kind === "byResolution") credits = p.byResolution?.[opts.resolution ?? p.defaultResolution ?? ""] ?? null;
  else if (p.kind === "byQuality") credits = p.byQuality?.[opts.quality ?? p.defaultQuality ?? ""] ?? null;
  else if (p.kind === "perMegapixel") {
    // Edit mode is a flat per-image price when the owner page declares one
    // (qwen/image-to-image); otherwise rate x megapixels of the size preset.
    if (p.editFlat !== undefined && opts.referenceCount > 0) credits = p.editFlat;
    else {
      const mp = p.sizeMegapixels?.[opts.size ?? p.defaultSize ?? ""];
      credits = mp !== undefined && p.rate !== undefined ? Math.round(p.rate * mp * 1000) / 1000 : null;
    }
  } else if (p.kind === "usageBased") credits = 0; // token-metered: exact:false renders usage-based, never a number
  if (credits === null) return null;
  if (p.refCredits && opts.referenceCount > 0) {
    const billable = p.refCredits.firstFree ? Math.max(0, opts.referenceCount - 1) : opts.referenceCount;
    credits += billable * p.refCredits.each;
  }
  return { providerCredits: credits, exact: p.exact, source: p.source, basis: p.basis };
}

// Provider credits to show before the user starts; label tells whether this is
// a lower bound ("from") or a published fixed price. Unpriced models return
// null: the quote route lists them disabled with a reason.
export function imageEstimate(r: ImageRequest): { providerCredits: number; exact: boolean; source: string; basis?: string } | null {
  const def = imageModelDef(r.model);
  if (!def) return null;
  return priceImage(def, { resolution: r.resolution, quality: r.quality, size: r.aspectRatio, referenceCount: r.referenceCount });
}

// Default priority (unchanged from the original lineup): with reference images
// the older Grok, without references GPT-4o. Others are alternatives.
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
  return {
    models: IMAGE_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      maker: m.maker,
      makerGroup: m.makerGroup ?? null,
      maxPromptChars: m.maxPrompt ?? null,
      minPromptChars: m.minPrompt ?? null,
      maxReferences: m.maxRefs,
      referencesRequired: !!m.refsRequired,
      referenceField: m.refField ?? null,
      aspectKey: m.aspectKey ?? "aspect_ratio",
      aspectRatios: m.aspectRatios ?? [],
      aspectRequired: m.aspectRequired,
      editAspectRatios: m.editAspectRatios ?? null,
      resolutions: m.resolutions ?? null,
      editResolutions: m.editResolutions ?? null,
      outputFormats: m.outputFormats ?? null,
      qualities: m.qualities ?? null,
      qualityRequired: !!m.qualityRequired,
      numImages: m.numImages ?? null,
      advanced: m.advanced ?? [],
      disabledReason: m.disabledReason ?? null,
      notes: MODEL_NOTES[m.id] ?? null,
    })),
    priority: IMAGE_MODEL_PRIORITY,
  };
}
