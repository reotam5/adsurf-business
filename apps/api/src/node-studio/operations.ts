// Flows-parity operation models: image/video upscale, lip sync, talking photo,
// video edit. Provider schemas and owner-page pricing were fetched live
// 2026-11-05; sources are cited per model below.
//
// This module is PURE: builders and validators take already-resolved inputs
// (role-keyed URLs or asset:// bindings, verified media metadata, parameters,
// compiled prompt) and throw StudioError on any violation. The same functions
// run at quote time (asset:// bindings + DB metadata) and at run time (fresh
// DB metadata + signed URLs), so quote admission and run admission can never
// disagree. No provider or DB calls happen here.

import { StudioError } from "./types.js";

export const OPERATION_MODEL_IDS = [
  "topaz/image-upscale",
  "topaz/video-upscale",
  "volcengine/video-to-video-lip-sync",
  "infinitalk/from-audio",
  "wan/2-7-videoedit",
] as const;
export type OperationModelId = (typeof OPERATION_MODEL_IDS)[number];
export const isOperationModel = (id: string): id is OperationModelId =>
  (OPERATION_MODEL_IDS as readonly string[]).includes(id);

// Verified-metadata view of one bound asset. fps arrives as a rational; use
// fpsValue() to read it. Fields are null when the probe could not establish
// them - every consumer below treats null as REJECT (fail closed), matching
// the Seedance reference-media posture.
export type OperationMediaInfo = {
  kind: string; // actual asset kind: image | video | audio
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: { numerator: number; denominator: number } | null;
  verified: boolean; // assetMediaMetadata(a)?.status === "verified"
};

const fpsValue = (m: OperationMediaInfo): number | null =>
  m.fps && m.fps.denominator > 0 ? m.fps.numerator / m.fps.denominator : null;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const int = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
};

function one(roles: Record<string, OperationMediaInfo[]>, role: string, label: string, required: boolean): OperationMediaInfo | null {
  const rows = roles[role] ?? [];
  if (rows.length === 0) {
    if (required) throw new StudioError(400, "invalid_parameters", `${label}を接続してください。`);
    return null;
  }
  if (rows.length > 1) throw new StudioError(400, "invalid_parameters", `${label}は1件までです。`);
  return rows[0];
}

function requireVerified(m: OperationMediaInfo, label: string): void {
  if (!m.verified) throw new StudioError(400, "unsupported_media", `${label}のメディア情報を確認できません。アップロードし直してください。`);
}
function requireDimensions(m: OperationMediaInfo, label: string): { width: number; height: number } {
  requireVerified(m, label);
  if (typeof m.width !== "number" || typeof m.height !== "number" || m.width <= 0 || m.height <= 0)
    throw new StudioError(400, "unsupported_media", `${label}の解像度を確認できません。`);
  return { width: m.width, height: m.height };
}
function requireDuration(m: OperationMediaInfo, label: string): number {
  requireVerified(m, label);
  if (typeof m.durationSeconds !== "number" || !(m.durationSeconds > 0) || !Number.isFinite(m.durationSeconds))
    throw new StudioError(400, "unsupported_media", `${label}の長さを確認できません。`);
  return m.durationSeconds;
}

// ---- Media admission (quote AND run; parameters known, prompt not needed) --

// topaz/image-upscale: https://docs.kie.ai/market/topaz/image-upscale
// image_url jpeg/png/webp <=10MB; upscale_factor required (string) "2" default,
// marketing "up to 4x"; provider constraint: output long side <= 20,000px.
export const TOPAZ_IMAGE_MAX_OUTPUT_LONG_SIDE = 20000;
function validateTopazImage(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const img = one(roles, "source_image", "元画像", true)!;
  const { width, height } = requireDimensions(img, "元画像");
  const factor = topazImageFactor(parameters);
  if (Math.max(width, height) * factor > TOPAZ_IMAGE_MAX_OUTPUT_LONG_SIDE)
    throw new StudioError(400, "unsupported_media", "出力の長辺が20,000pxを超えます。アップスケール係数を下げてください。");
}
function topazImageFactor(parameters: Record<string, unknown>): number {
  const raw = str(parameters.upscaleFactor) ?? "2";
  if (raw !== "2" && raw !== "4") throw new StudioError(400, "invalid_parameters", "アップスケール係数は2または4です。");
  return Number(raw);
}

// topaz/video-upscale: https://docs.kie.ai/market/topaz/video-upscale
// video_url mp4/quicktime/x-matroska <=50MB; upscale_factor "1"|"2"|"4"
// (default "2"). Duration must be verifiable for the per-second quote.
function validateTopazVideo(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true)!;
  requireDuration(video, "元動画"); // per-second billing: unknown duration = no honest quote
  topazVideoFactor(parameters);
}
function topazVideoFactor(parameters: Record<string, unknown>): string {
  const raw = str(parameters.upscaleFactor) ?? "2";
  if (raw !== "1" && raw !== "2" && raw !== "4") throw new StudioError(400, "invalid_parameters", "アップスケール係数は1・2・4のいずれかです。");
  return raw;
}

// volcengine/video-to-video-lip-sync:
// https://docs.kie.ai/market/volcengine/video-to-video-lip-sync
// mode lite|basic (required). Video mp4/mov/mkv <=500MB, resolution 360p-1080p
// (conservative: frame height must be 360..1080), 24-60fps, bitrate 1-30Mbps.
// Audio mp3/wav/aac/m4a/ogg <=10MB, >1s, <=240s (lite) / <=210s (basic).
// lite-only: align_audio, align_audio_reverse (requires align_audio),
// templ_start_seconds. separate_vocal and open_scenedet are booleans.
function volcengineMode(parameters: Record<string, unknown>): "lite" | "basic" {
  const raw = str(parameters.mode) ?? "lite";
  if (raw !== "lite" && raw !== "basic") throw new StudioError(400, "invalid_parameters", "モードは lite または basic です。");
  return raw;
}
function validateVolcengine(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true)!;
  const audio = one(roles, "speech_audio", "音声", true)!;
  const { height } = requireDimensions(video, "元動画");
  if (height < 360 || height > 1080) throw new StudioError(400, "unsupported_media", "元動画の解像度は360p〜1080pです。");
  const fps = fpsValue(video);
  if (fps === null || fps < 24 || fps > 60) throw new StudioError(400, "unsupported_media", "元動画のフレームレートは24〜60fpsです。");
  const videoSeconds = requireDuration(video, "元動画");
  const bitrateMbps = (video.sizeBytes * 8) / videoSeconds / 1_000_000;
  if (bitrateMbps < 1 || bitrateMbps > 30) throw new StudioError(400, "unsupported_media", "元動画のビットレートは1〜30Mbpsです。");
  const audioSeconds = requireDuration(audio, "音声");
  const mode = volcengineMode(parameters);
  const maxAudio = mode === "lite" ? 240 : 210;
  if (audioSeconds <= 1 || audioSeconds > maxAudio)
    throw new StudioError(400, "unsupported_media", `音声は1秒より長く${maxAudio}秒以内にしてください（${mode}モード）。`);
  if (bool(parameters.alignAudioReverse) && !bool(parameters.alignAudio))
    throw new StudioError(400, "invalid_parameters", "align_audio_reverse には align_audio が必要です。");
  if (mode === "basic" && (bool(parameters.alignAudio) !== undefined || bool(parameters.alignAudioReverse) !== undefined || parameters.templStartSeconds !== undefined))
    throw new StudioError(400, "invalid_parameters", "align_audio / align_audio_reverse / templ_start_seconds は lite モード専用です。");
  const templ = parameters.templStartSeconds;
  if (templ !== undefined && (typeof Number(templ) !== "number" || !Number.isFinite(Number(templ)) || Number(templ) < 0))
    throw new StudioError(400, "invalid_parameters", "templ_start_seconds は0以上の数値です。");
}

// infinitalk/from-audio: https://docs.kie.ai/market/infinitalk/from-audio
// image_url jpeg/png/webp <=10MB; audio_url mp3/wav/aac/m4a/ogg <=10MB and
// <=15s; prompt REQUIRED <=5000 chars; resolution 480p|720p default 480p.
function validateInfinitalk(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const img = one(roles, "source_image", "元画像", true)!;
  requireVerified(img, "元画像");
  const audio = one(roles, "speech_audio", "音声", true)!;
  const audioSeconds = requireDuration(audio, "音声");
  if (audioSeconds > 15) throw new StudioError(400, "unsupported_media", "音声は15秒以内にしてください。");
  infinitalkResolution(parameters);
}
function infinitalkResolution(parameters: Record<string, unknown>): "480p" | "720p" {
  const raw = str(parameters.resolution) ?? "480p";
  if (raw !== "480p" && raw !== "720p") throw new StudioError(400, "invalid_parameters", "解像度は480pまたは720pです。");
  return raw;
}

// wan/2-7-videoedit: https://docs.kie.ai/market/wan/2-7-videoedit
// nsfw_checker is never sent: its default false (no additional filtering)
// matches the owner's approved posture (user phonemsg-01M6HV7FFKCG0JAYV9BQY89CTA,
// 2026-11-03), and the API schema ignore-lists the property anyway.
// source video mp4/mov <=100MB, 2-10s, width/height 240..4096, aspect 1:8..8:1.
// reference_image jpeg/jpg/png(no-alpha)/webp 240..8000px: alpha is not
// verifiable from our probed metadata, so the role stays disabled in the
// capabilities contract until the probe reports alpha.
function validateWanEdit(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true)!;
  const { width, height } = requireDimensions(video, "元動画");
  if (width < 240 || width > 4096 || height < 240 || height > 4096)
    throw new StudioError(400, "unsupported_media", "元動画の幅・高さは240〜4096pxです。");
  const aspect = width / height;
  if (aspect < 1 / 8 || aspect > 8) throw new StudioError(400, "unsupported_media", "元動画のアスペクト比は1:8〜8:1です。");
  const seconds = requireDuration(video, "元動画");
  if (seconds < 2 || seconds > 10) throw new StudioError(400, "unsupported_media", "元動画は2〜10秒にしてください。");
  if ((roles["reference_image"] ?? []).length > 0)
    throw new StudioError(400, "capability_unavailable", "参照画像はアルファチャンネルを検証できないため現在利用できません。");
  const duration = parameters.duration;
  if (duration !== undefined) {
    const d = int(duration);
    if (d === undefined || (d !== 0 && (d < 2 || d > 10))) throw new StudioError(400, "invalid_parameters", "出力の長さは0（入力と同じ）または2〜10秒です。");
  }
  const ar = str(parameters.aspectRatio);
  if (ar && !["16:9", "9:16", "1:1", "4:3", "3:4"].includes(ar)) throw new StudioError(400, "invalid_parameters", "アスペクト比の値が対象外です。");
  const audio = str(parameters.audioSetting);
  if (audio && audio !== "auto" && audio !== "origin") throw new StudioError(400, "invalid_parameters", "音声設定は auto または origin です。");
  const neg = str(parameters.negativePrompt);
  if (neg && neg.length > 500) throw new StudioError(400, "invalid_parameters", "除外プロンプトは500文字までです。");
}

// Shared quote/run admission. Media-level constraints only; prompt and
// parameter-shape validation also live in buildOperationInput so both the
// quote path (asset:// bindings) and the run path (signed URLs) re-check them.
export function validateOperationMedia(modelId: string, roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  switch (modelId) {
    case "topaz/image-upscale": return validateTopazImage(roles, parameters);
    case "topaz/video-upscale": return validateTopazVideo(roles, parameters);
    case "volcengine/video-to-video-lip-sync": return validateVolcengine(roles, parameters);
    case "infinitalk/from-audio": return validateInfinitalk(roles, parameters);
    case "wan/2-7-videoedit": return validateWanEdit(roles, parameters);
    default: throw new StudioError(400, "invalid_model", "未対応のモデルです。");
  }
}

// ---- Provider input builder (quote with asset:// ids, run with signed URLs) --

function urlOne(roleUrls: Record<string, string[]>, role: string, label: string, required: boolean): string | null {
  const rows = roleUrls[role] ?? [];
  if (rows.length === 0) {
    if (required) throw new StudioError(400, "invalid_parameters", `${label}を接続してください。`);
    return null;
  }
  if (rows.length > 1) throw new StudioError(400, "invalid_parameters", `${label}は1件までです。`);
  return rows[0];
}

export function buildOperationInput(modelId: string, roleUrls: Record<string, string[]>, parameters: Record<string, unknown>, prompt: string): Record<string, unknown> {
  switch (modelId) {
    case "topaz/image-upscale":
      return { image_url: urlOne(roleUrls, "source_image", "元画像", true), upscale_factor: String(topazImageFactor(parameters)) };
    case "topaz/video-upscale":
      return { video_url: urlOne(roleUrls, "source_video", "元動画", true), upscale_factor: topazVideoFactor(parameters) };
    case "volcengine/video-to-video-lip-sync": {
      const mode = volcengineMode(parameters);
      const input: Record<string, unknown> = {
        video_url: urlOne(roleUrls, "source_video", "元動画", true),
        audio_url: urlOne(roleUrls, "speech_audio", "音声", true),
        mode,
      };
      const separateVocal = bool(parameters.separateVocal);
      if (separateVocal !== undefined) input.separate_vocal = separateVocal;
      const openScenedet = bool(parameters.openScenedet);
      if (openScenedet !== undefined) input.open_scenedet = openScenedet;
      if (mode === "lite") {
        const align = bool(parameters.alignAudio);
        if (align !== undefined) input.align_audio = align;
        const alignReverse = bool(parameters.alignAudioReverse);
        if (alignReverse !== undefined) input.align_audio_reverse = alignReverse;
        const templ = parameters.templStartSeconds;
        if (templ !== undefined) input.templ_start_seconds = Number(templ);
      }
      return input;
    }
    case "infinitalk/from-audio": {
      if (!prompt) throw new StudioError(400, "invalid_parameters", "プロンプトが空です。");
      if (prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "プロンプトは接続元を含めて5000文字までです。");
      return {
        image_url: urlOne(roleUrls, "source_image", "元画像", true),
        audio_url: urlOne(roleUrls, "speech_audio", "音声", true),
        prompt,
        resolution: infinitalkResolution(parameters),
      };
    }
    case "wan/2-7-videoedit": {
      if (prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "プロンプトは接続元を含めて5000文字までです。");
      const input: Record<string, unknown> = { video_url: urlOne(roleUrls, "source_video", "元動画", true) };
      if (prompt) input.prompt = prompt;
      const ref = urlOne(roleUrls, "reference_image", "参照画像", false);
      if (ref) input.reference_image = ref;
      const neg = str(parameters.negativePrompt);
      if (neg) input.negative_prompt = neg;
      input.resolution = str(parameters.resolution) ?? "1080p";
      const ar = str(parameters.aspectRatio);
      if (ar) input.aspect_ratio = ar;
      const d = parameters.duration !== undefined ? int(parameters.duration) : undefined;
      if (d !== undefined) input.duration = d;
      input.audio_setting = str(parameters.audioSetting) ?? "auto";
      const extend = bool(parameters.promptExtend);
      input.prompt_extend = extend ?? true;
      // nsfw_checker is never sent: official schema (docs.kie.ai/market/wan/2-7-videoedit,
      // verified live 2026-11-06) lists it optional, default false = no additional
      // filtering; the provider default already matches the owner's posture.
      return input;
    }
    default: throw new StudioError(400, "invalid_model", "未対応のモデルです。");
  }
}

// ---- Estimates (owner-page pricing fetched live 2026-11-05; see catalog) ----

export type OperationEstimateMedia = Record<string, { durationSeconds: number | null; width: number | null; height: number | null } | undefined>;

export function estimateOperationCredits(
  modelId: string,
  parameters: Record<string, unknown>,
  media: OperationEstimateMedia | undefined,
): { providerCredits: number; exact: boolean; source: string; basis?: string } | null {
  switch (modelId) {
    case "topaz/image-upscale": {
      // https://kie.ai/topaz-image-upscale + pricing table (2026-11-05):
      // 10 credits per image up to 2K, 20 credits per image up to 4K. Whether
      // the tier reads the input or output resolution is not stated; above-4K
      // pricing is unpublished.
      const m = media?.["source_image"];
      if (!m || typeof m.width !== "number" || typeof m.height !== "number") return null;
      const factor = topazImageFactor(parameters);
      const outLong = Math.max(m.width, m.height) * factor;
      const source = "https://kie.ai/topaz-image-upscale";
      if (outLong <= 2000) return { providerCredits: 10, exact: true, source };
      if (outLong <= 4000) return { providerCredits: 20, exact: false, source, basis: "4Kティアは1枚20クレジット（販売者ページ）。ティア基準（入力/出力解像度のどちらか）は未記載のため概算です。実際の使用量で精算します。" };
      return { providerCredits: 20, exact: false, source, basis: "4K超の出力価格は未公表です。表示は4Kティアの金額で、実際の請求は使用量で精算されます。" };
    }
    case "topaz/video-upscale": {
      // https://kie.ai/topaz-video-upscaler (2026-11-05): 8 credits/second for
      // 1x and 2x, 14 credits/second for 4x. Fractional-second rounding and any
      // minimum are unpublished; duration comes from verified asset metadata.
      const seconds = media?.["source_video"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const rate = topazVideoFactor(parameters) === "4" ? 14 : 8;
      return { providerCredits: rate * Math.ceil(seconds), exact: false, source: "https://kie.ai/topaz-video-upscaler", basis: "1秒あたりの課金（端数処理・最低課金は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。" };
    }
    case "volcengine/video-to-video-lip-sync": {
      // https://kie.ai/volcengine-video-to-video-lip-sync (2026-11-05):
      // "Pricing: 8 credits per second", one price option. Billable duration
      // (video vs audio vs max) is unstated; use the longer input conservatively.
      const v = media?.["source_video"]?.durationSeconds;
      const a = media?.["speech_audio"]?.durationSeconds;
      if (typeof v !== "number" || !(v > 0) || typeof a !== "number" || !(a > 0)) return null;
      return { providerCredits: 8 * Math.ceil(Math.max(v, a)), exact: false, source: "https://kie.ai/volcengine-video-to-video-lip-sync", basis: "1秒あたり8クレジット（販売者ページ）。課金対象の時間基準（動画/音声のどちらか）は未記載のため長い方で概算。実際の使用量で精算します。" };
    }
    case "infinitalk/from-audio": {
      // https://kie.ai/infinitalk-from-audio (2026-11-05): 3 credits/second at
      // 480p, 12 credits/second at 720p. Per audio second; rounding unpublished.
      const seconds = media?.["speech_audio"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const rate = infinitalkResolution(parameters) === "720p" ? 12 : 3;
      return { providerCredits: rate * Math.ceil(seconds), exact: false, source: "https://kie.ai/infinitalk-from-audio", basis: "音声1秒あたりの課金（端数処理は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。" };
    }
    case "wan/2-7-videoedit": {
      // https://kie.ai/wan-2-7-videoedit (2026-11-05): 16 credits/second at
      // 720p, 24 credits/second at 1080p.
      const seconds = media?.["source_video"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const rate = (str(parameters.resolution) ?? "1080p") === "720p" ? 16 : 24;
      return { providerCredits: rate * Math.ceil(seconds), exact: false, source: "https://kie.ai/wan-2-7-videoedit", basis: "1秒あたりの課金（端数処理は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。" };
    }
    default: return null;
  }
}
