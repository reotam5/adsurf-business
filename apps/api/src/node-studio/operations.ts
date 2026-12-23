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

function one(
  roles: Record<string, OperationMediaInfo[]>,
  role: string,
  label: string,
  required: boolean,
): OperationMediaInfo | null {
  const rows = roles[role] ?? [];
  // A missing role is no longer rejected locally: the builder omits the field
  // and the provider's own error comes back. `required` kept for call-site
  // readability. Over-one stays: the wire field takes a single URL and picking
  // one would silently drop a connection.
  if (rows.length === 0) return null;
  if (rows.length > 1) throw new StudioError(400, "invalid_parameters", `${label}は1件までです。`);
  return rows[0];
}

function requireVerified(m: OperationMediaInfo, label: string): void {
  if (!m.verified)
    throw new StudioError(
      400,
      "unsupported_media",
      `${label}のメディア情報を確認できません。アップロードし直してください。`,
    );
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
// Media must stay verifiable: the quote tier reads real dimensions. Factor and
// output-size limits are the provider's to enforce, not ours.
function validateTopazImage(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const img = one(roles, "source_image", "元画像", true);
  if (!img) return;
  requireDimensions(img, "元画像");
}

// Never throws: the estimate falls back to the highest tier for an
// unparsable factor, and the builder passes the user's value through.
function topazImageFactor(parameters: Record<string, unknown>): number {
  const raw = str(parameters.upscaleFactor) ?? "2";
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : Number.NaN;
}

// topaz/video-upscale: https://docs.kie.ai/market/topaz/video-upscale
// video_url mp4/quicktime/x-matroska <=50MB; upscale_factor "1"|"2"|"4"
// (default "2"). Duration must be verifiable for the per-second quote.
function validateTopazVideo(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true);
  if (!video) return;
  requireDuration(video, "元動画"); // per-second billing: unknown duration = no honest quote
}

// Never throws: the raw value goes to the provider; the estimate treats an
// unparsable factor as the highest rate.
function topazVideoFactor(parameters: Record<string, unknown>): string {
  return str(parameters.upscaleFactor) ?? "2";
}

// volcengine/video-to-video-lip-sync:
// https://docs.kie.ai/market/volcengine/video-to-video-lip-sync
// Endpoint notes (provider-enforced, not locally validated): mode lite|basic;
// lite-only params align_audio / align_audio_reverse / templ_start_seconds;
// separate_vocal and open_scenedet are booleans.
function volcengineMode(parameters: Record<string, unknown>): string {
  return str(parameters.mode) ?? "lite";
}

// Verification only: both durations feed the per-second quote. Resolution/fps/
// bitrate/audio-length/mode rules are the provider's to enforce.
function validateVolcengine(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true);
  if (video) requireDuration(video, "元動画");
  const audio = one(roles, "speech_audio", "音声", true);
  if (audio) requireDuration(audio, "音声");
}

// infinitalk/from-audio: https://docs.kie.ai/market/infinitalk/from-audio
// Endpoint notes (provider-enforced, not locally validated): resolution
// 480p|720p default 480p; prompt required by the provider.
function validateInfinitalk(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const img = one(roles, "source_image", "元画像", true);
  if (img) requireVerified(img, "元画像");
  const audio = one(roles, "speech_audio", "音声", true);
  if (audio) requireDuration(audio, "音声"); // per-second quote
}

// Never throws: the raw value goes to the provider; the estimate treats an
// unparsable resolution as the higher rate.
function infinitalkResolution(parameters: Record<string, unknown>): string {
  return str(parameters.resolution) ?? "480p";
}

// wan/2-7-videoedit: https://docs.kie.ai/market/wan/2-7-videoedit
// nsfw_checker is never sent: its default false (no additional filtering)
// matches the owner's approved posture (user phonemsg-01M6HV7FFKCG0JAYV9BQY89CTA,
// 2026-11-03), and the API schema ignore-lists the property anyway.
// source video mp4/mov <=100MB, 2-10s, width/height 240..4096, aspect 1:8..8:1.
// reference_image jpeg/jpg/png(no-alpha)/webp 240..8000px: alpha is not
// verifiable from our probed metadata, so the role stays disabled in the
// capabilities contract until the probe reports alpha.
// Verification only: the per-second quote needs a real duration. All policy
// ranges (size/aspect/duration/params) and the alpha-channel admission gate
// are removed: the provider enforces its own input rules and its actual error
// reaches the user.
function validateWanEdit(roles: Record<string, OperationMediaInfo[]>, parameters: Record<string, unknown>): void {
  const video = one(roles, "source_video", "元動画", true);
  if (video) requireDuration(video, "元動画");
}

// Shared quote/run admission. Media-level constraints only; prompt and
// parameter-shape validation also live in buildOperationInput so both the
// quote path (asset:// bindings) and the run path (signed URLs) re-check them.
export function validateOperationMedia(
  modelId: string,
  roles: Record<string, OperationMediaInfo[]>,
  parameters: Record<string, unknown>,
): void {
  switch (modelId) {
    case "topaz/image-upscale":
      return validateTopazImage(roles, parameters);
    case "topaz/video-upscale":
      return validateTopazVideo(roles, parameters);
    case "volcengine/video-to-video-lip-sync":
      return validateVolcengine(roles, parameters);
    case "infinitalk/from-audio":
      return validateInfinitalk(roles, parameters);
    case "wan/2-7-videoedit":
      return validateWanEdit(roles, parameters);
    default:
      throw new StudioError(400, "invalid_model", "未対応のモデルです。");
  }
}

// ---- Provider input builder (quote with asset:// ids, run with signed URLs) --

function urlOne(roleUrls: Record<string, string[]>, role: string, label: string, required: boolean): string | null {
  const rows = roleUrls[role] ?? [];
  // Same contract as one(): absent roles are omitted, not blocked locally.
  if (rows.length === 0) return null;
  if (rows.length > 1) throw new StudioError(400, "invalid_parameters", `${label}は1件までです。`);
  return rows[0];
}

// Absent roles arrive as null from urlOne; they are omitted from the body so
// the provider answers with its own missing-field error (never a fabricated
// placeholder, never a local block).
const stripNulls = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

export function buildOperationInput(
  modelId: string,
  roleUrls: Record<string, string[]>,
  parameters: Record<string, unknown>,
  prompt: string,
): Record<string, unknown> {
  switch (modelId) {
    case "topaz/image-upscale":
      return stripNulls({
        image_url: urlOne(roleUrls, "source_image", "元画像", true),
        upscale_factor: str(parameters.upscaleFactor) ?? "2",
      });
    case "topaz/video-upscale":
      return stripNulls({
        video_url: urlOne(roleUrls, "source_video", "元動画", true),
        upscale_factor: topazVideoFactor(parameters),
      });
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
      // Documented as lite-only, but a set value is always sent: silently
      // dropping it hides intent; the provider rejects what it cannot use.
      const align = bool(parameters.alignAudio);
      if (align !== undefined) input.align_audio = align;
      const alignReverse = bool(parameters.alignAudioReverse);
      if (alignReverse !== undefined) input.align_audio_reverse = alignReverse;
      const templ = parameters.templStartSeconds;
      if (templ !== undefined) input.templ_start_seconds = templ;
      return stripNulls(input);
    }
    case "infinitalk/from-audio": {
      return stripNulls({
        image_url: urlOne(roleUrls, "source_image", "元画像", true),
        audio_url: urlOne(roleUrls, "speech_audio", "音声", true),
        prompt,
        resolution: infinitalkResolution(parameters),
        ...(parameters.seed === undefined ? {} : { seed: parameters.seed }),
      });
    }
    case "wan/2-7-videoedit": {
      const input: Record<string, unknown> = { video_url: urlOne(roleUrls, "source_video", "元動画", true) };
      if (prompt) input.prompt = prompt;
      const ref = urlOne(roleUrls, "reference_image", "参照画像", false);
      if (ref) input.reference_image = ref;
      const neg = str(parameters.negativePrompt);
      if (neg) input.negative_prompt = neg;
      input.resolution = str(parameters.resolution) ?? "1080p";
      const ar = str(parameters.aspectRatio);
      if (ar) input.aspect_ratio = ar;
      if (parameters.duration !== undefined) {
        const d = int(parameters.duration);
        input.duration = d !== undefined ? d : parameters.duration;
      }

      input.audio_setting = str(parameters.audioSetting) ?? "auto";
      const extend = bool(parameters.promptExtend);
      input.prompt_extend = extend ?? true;
      // nsfw_checker is never sent: official schema (docs.kie.ai/market/wan/2-7-videoedit,
      // verified live 2026-11-06) lists it optional, default false = no additional
      // filtering; the provider default already matches the owner's posture.
      return stripNulls(input);
    }
    default:
      throw new StudioError(400, "invalid_model", "未対応のモデルです。");
  }
}

// ---- Estimates (owner-page pricing fetched live 2026-11-05; see catalog) ----

export type OperationEstimateMedia = Record<
  string,
  { durationSeconds: number | null; width: number | null; height: number | null } | undefined
>;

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
      if (!Number.isFinite(factor) || ![2, 4].includes(factor)) return null;
      const outLong = Math.max(m.width, m.height) * factor;
      const source = "https://kie.ai/topaz-image-upscale";
      if (outLong <= 2000) return { providerCredits: 10, exact: true, source };
      if (outLong <= 4000)
        return {
          providerCredits: 20,
          exact: false,
          source,
          basis:
            "4Kティアは1枚20クレジット（販売者ページ）。ティア基準（入力/出力解像度のどちらか）は未記載のため概算です。実際の使用量で精算します。",
        };
      return {
        providerCredits: 20,
        exact: false,
        source,
        basis: "4K超の出力価格は未公表です。表示は4Kティアの金額で、実際の請求は使用量で精算されます。",
      };
    }
    case "topaz/video-upscale": {
      // https://kie.ai/topaz-video-upscaler (2026-11-05): 8 credits/second for
      // 1x and 2x, 14 credits/second for 4x. Fractional-second rounding and any
      // minimum are unpublished; duration comes from verified asset metadata.
      const seconds = media?.["source_video"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const f = topazVideoFactor(parameters);
      if (!["1", "2", "4"].includes(f)) return null;
      const rate = f === "1" || f === "2" ? 8 : 14;
      return {
        providerCredits: rate * Math.ceil(seconds),
        exact: false,
        source: "https://kie.ai/topaz-video-upscaler",
        basis: "1秒あたりの課金（端数処理・最低課金は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。",
      };
    }
    case "volcengine/video-to-video-lip-sync": {
      // https://kie.ai/volcengine-video-to-video-lip-sync (2026-11-05):
      // "Pricing: 8 credits per second", one price option. Billable duration
      // (video vs audio vs max) is unstated; use the longer input conservatively.
      const v = media?.["source_video"]?.durationSeconds;
      const a = media?.["speech_audio"]?.durationSeconds;
      if (typeof v !== "number" || !(v > 0) || typeof a !== "number" || !(a > 0)) return null;
      return {
        providerCredits: 8 * Math.ceil(Math.max(v, a)),
        exact: false,
        source: "https://kie.ai/volcengine-video-to-video-lip-sync",
        basis:
          "1秒あたり8クレジット（販売者ページ）。課金対象の時間基準（動画/音声のどちらか）は未記載のため長い方で概算。実際の使用量で精算します。",
      };
    }
    case "infinitalk/from-audio": {
      // https://kie.ai/infinitalk-from-audio (2026-11-05): 3 credits/second at
      // 480p, 12 credits/second at 720p. Per audio second; rounding unpublished.
      const seconds = media?.["speech_audio"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const resolution = infinitalkResolution(parameters);
      if (!["480p", "720p"].includes(resolution)) return null;
      const rate = resolution === "480p" ? 3 : 12;
      return {
        providerCredits: rate * Math.ceil(seconds),
        exact: false,
        source: "https://kie.ai/infinitalk-from-audio",
        basis: "音声1秒あたりの課金（端数処理は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。",
      };
    }
    case "wan/2-7-videoedit": {
      // https://kie.ai/wan-2-7-videoedit (2026-11-05): 16 credits/second at
      // 720p, 24 credits/second at 1080p.
      const seconds = media?.["source_video"]?.durationSeconds;
      if (typeof seconds !== "number" || !(seconds > 0)) return null;
      const rate = (str(parameters.resolution) ?? "1080p") === "720p" ? 16 : 24;
      return {
        providerCredits: rate * Math.ceil(seconds),
        exact: false,
        source: "https://kie.ai/wan-2-7-videoedit",
        basis: "1秒あたりの課金（端数処理は未公表）。秒単位で切り上げた概算で、実際の使用量で精算します。",
      };
    }
    default:
      return null;
  }
}
