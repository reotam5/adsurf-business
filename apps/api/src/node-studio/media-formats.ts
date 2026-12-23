// Single declarative table of stored media formats. Storage extensions,
// download filenames, upload admission and SVG handling read this table; a new
// format is one row, never a per-call-site branch.
export type MediaFormat = {
  mime: string;
  ext: string;
  kind: "image" | "video" | "audio" | "document" | "midi";
  vector?: boolean;
  animatedCapable?: boolean;
  animationUnverifiedGate?: boolean;
  /** per-format upload cap; overrides the kind default (set only from a qualified provider boundary) */ maxBytes?: number;
  /** document content check; no entry = no document admission */ doc?: "pdf" | "ole2" | "zip" | "text" | "smf";
  /** extra declared MIME spellings accepted on import and stored as `mime` */ aliases?: string[];
  /** extra accepted file extensions (picker only) */ extraExts?: string[];
};

export const MEDIA_FORMATS: MediaFormat[] = [
  // PNG can be animated (APNG): never assume a still. It only gates when the probe verified animation.
  { mime: "image/png", ext: "png", kind: "image", animatedCapable: true },
  { mime: "image/jpeg", ext: "jpg", kind: "image" },
  { mime: "image/webp", ext: "webp", kind: "image", animatedCapable: true, animationUnverifiedGate: true },
  { mime: "image/gif", ext: "gif", kind: "image", animatedCapable: true, animationUnverifiedGate: true },
  { mime: "image/svg+xml", ext: "svg", kind: "image", vector: true },
  { mime: "image/heic", ext: "heic", kind: "image" },
  { mime: "image/heif", ext: "heif", kind: "image" },
  { mime: "image/avif", ext: "avif", kind: "image" },
  { mime: "video/mp4", ext: "mp4", kind: "video" },
  { mime: "video/quicktime", ext: "mov", kind: "video" },
  { mime: "video/x-matroska", ext: "mkv", kind: "video" },
  { mime: "video/webm", ext: "webm", kind: "video" },
  { mime: "audio/mpeg", ext: "mp3", kind: "audio" },
  { mime: "audio/wav", ext: "wav", kind: "audio" },
  { mime: "audio/ogg", ext: "ogg", kind: "audio" },
  { mime: "audio/aac", ext: "aac", kind: "audio" },
  { mime: "audio/mp4", ext: "m4a", kind: "audio" },
  { mime: "audio/flac", ext: "flac", kind: "audio" },
  { mime: "application/pdf", ext: "pdf", kind: "document", maxBytes: 100_000_000, doc: "pdf" }, // SOC-qualified provider bound (Wan 3.0 docs, 100 MB)
  // Provider-supported documents (Wan 3.0 file-to-video, docs.kie.ai/market/wan/3-0-video: docx/doc/xlsx/xls/pptx/ppt/pdf/txt/key/pages/numbers/md, <=100 MB).
  // MIME spellings below are the standard registered ones; SOC must qualify aliases and per-type caps. Bytes are stored as-is, never opened here.
  { mime: "application/msword", ext: "doc", kind: "document", maxBytes: 100_000_000, doc: "ole2" },
  {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
    kind: "document",
    maxBytes: 100_000_000,
    doc: "zip",
  },
  { mime: "application/vnd.ms-excel", ext: "xls", kind: "document", maxBytes: 100_000_000, doc: "ole2" },
  {
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: "xlsx",
    kind: "document",
    maxBytes: 100_000_000,
    doc: "zip",
  },
  { mime: "application/vnd.ms-powerpoint", ext: "ppt", kind: "document", maxBytes: 100_000_000, doc: "ole2" },
  {
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ext: "pptx",
    kind: "document",
    maxBytes: 100_000_000,
    doc: "zip",
  },
  { mime: "application/vnd.apple.keynote", ext: "key", kind: "document", maxBytes: 100_000_000, doc: "zip" },
  { mime: "application/vnd.apple.pages", ext: "pages", kind: "document", maxBytes: 100_000_000, doc: "zip" },
  { mime: "application/vnd.apple.numbers", ext: "numbers", kind: "document", maxBytes: 100_000_000, doc: "zip" },
  { mime: "text/plain", ext: "txt", kind: "document", maxBytes: 100_000_000, doc: "text" },
  { mime: "text/markdown", ext: "md", kind: "document", maxBytes: 100_000_000, doc: "text" },
  // Standard MIDI File. Own kind (never audio/document): no player, no waveform, download-only. Provider rule (Suno): MThd 00 00 00 06 header, source says 256KB with decimal/binary unspecified; app cap is the conservative 256000 bytes (not claimed as the provider limit).
  // MIME/extension mappings are the MDN Common_types ones (convention, not an IANA claim); canonical bytes decide validity.
  {
    mime: "audio/midi",
    ext: "mid",
    kind: "midi",
    maxBytes: 256_000,
    doc: "smf",
    aliases: ["audio/x-midi"],
    extraExts: ["midi"],
  },
];

const BY_MIME = new Map(
  MEDIA_FORMATS.flatMap((f) => [[f.mime, f] as const, ...(f.aliases ?? []).map((a) => [a, f] as const)]),
);

export const formatFor = (mime: string): MediaFormat | undefined =>
  BY_MIME.get(String(mime).split(";")[0].trim().toLowerCase());

export const extForMime = (mime: string): string => formatFor(mime)?.ext ?? "bin";

// SVG is active content. This is ONLY a cheap pre-filter in front of the
// contained parser verdict (a string check cannot judge XML encodings,
// namespaces or CSS); it never admits anything by itself. Stored bytes are never
// altered.
export function svgPrefilterIssue(bytes: Buffer): string | null {
  if (bytes.length > 5_000_000) return "too_large";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "not_utf8";
  }

  const t = text.replace(/^\uFEFF/, "");
  if (!/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(t)) return "not_svg";
  if (/<!DOCTYPE|<!ENTITY/i.test(t)) return "doctype";
  if (/<\s*(script|foreignObject|iframe|object|embed)\b/i.test(t)) return "active_element";
  if (/\son[a-z]+\s*=/i.test(t)) return "event_handler";
  if (/(href|src)\s*=\s*["']\s*(?!#)/i.test(t)) return "external_reference";
  if (/url\(\s*["']?\s*(?!#)/i.test(t)) return "external_reference";
  if (/@import|javascript:/i.test(t)) return "active_element";
  if (/\bstyle\s*=|<\s*style\b/i.test(t)) return "style";
  return null;
}

// What a raster still (annotation export, diff, PNG conversion) would change
// about an asset. Driven only by verified metadata and the format table, never
// by client-supplied values:
//  - "vector": SVG (the MIME alone proves it is vector).
//  - "animation": the contained probe verified animation.animated === true.
//  - "maybe_animation": a format that can be animated (GIF, WebP) whose probe
//    has not reported animation yet. MIME alone never proves motion, so callers
//    show conservative wording and do not state it as fact.
//  - null: nothing is lost by rasterizing, or the probe verified it is a still.
export type MeaningChange = "vector" | "animation" | "maybe_animation" | null;

export function rasterMeaningChange(asset: {
  contentType: string;
  mediaMetadata?: { status?: string; animation?: { animated: boolean }; vector?: boolean } | null;
}): MeaningChange {
  const f = formatFor(asset.contentType);
  if (!f) return null;
  if (f.vector || asset.mediaMetadata?.vector === true) return "vector";
  const m = asset.mediaMetadata;
  if (m?.status === "verified" && m.animation) return m.animation.animated ? "animation" : null;
  // Unverified: only formats that are animated in practice (GIF, WebP) get the conservative gate. PNG without a verified animation fact is treated as an ordinary still (legacy rows have no fact).
  return f.animationUnverifiedGate ? "maybe_animation" : null;
}

/** Upload cap for one stored type: the format row wins, then the kind default. */
export const UPLOAD_KIND_DEFAULT_MAX_BYTES: Record<string, number> = {
  image: 30_000_000,
  audio: 15_000_000,
  video: 200_000_000,
  document: 100_000_000,
  midi: 256_000,
};

export const uploadMaxBytes = (mime: string): number | undefined => {
  const f = formatFor(mime);
  return f ? (f.maxBytes ?? UPLOAD_KIND_DEFAULT_MAX_BYTES[f.kind]) : undefined;
};

/** Document admission: the content must look like its declared family. This is identity only; it never parses or executes the file. */
export function documentMagicOk(mime: string, b: Buffer): boolean {
  const f = formatFor(mime);
  if (!f || (f.kind !== "document" && f.kind !== "midi") || !f.doc) return false;
  const has = (sig: number[]) => sig.every((v, i) => b.length > i && b[i] === v);
  if (f.doc === "smf")
    return (
      b.length >= 14 && b.length <= (f.maxBytes ?? 256_000) && has([0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06])
    ); // MThd + length 6: cheap pre-check only; SMF identity is the contained verifier's
  if (f.doc === "pdf") return has([0x25, 0x50, 0x44, 0x46]);
  if (f.doc === "ole2") return has([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (f.doc === "zip") return has([0x50, 0x4b, 0x03, 0x04]);
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, 65536), { stream: true });
  } catch {
    return false;
  }

  return !b.subarray(0, 65536).includes(0);
}

export const documentUploadMimes = (): string[] =>
  MEDIA_FORMATS.filter((f) => f.doc).flatMap((f) => [f.mime, ...(f.aliases ?? [])]);

/** Canonical stored MIME for a declared one (alias import). */
export const canonicalMime = (mime: string): string => formatFor(mime)?.mime ?? mime;
export const uploadKindOf = (mime: string): string | undefined => formatFor(mime)?.kind;

/** Browser-safe projection of the upload policy: the web reads this from the catalog instead of keeping its own copy. */
export function uploadPolicyProjection() {
  const types = MEDIA_FORMATS.filter((f) => (f.kind !== "document" && f.kind !== "midi") || f.doc).flatMap((f) =>
    [f.mime, ...(f.aliases ?? [])].map((m, i) => ({
      mime: m,
      ext: f.ext,
      kind: f.kind,
      maxBytes: uploadMaxBytes(f.mime) ?? 0,
      ...(i === 0 && f.extraExts ? { extraExts: f.extraExts } : {}),
    })),
  );
  const docMax = Math.max(...types.filter((t) => t.kind === "document").map((t) => t.maxBytes), 0);
  return {
    types,
    kindMaxBytes: {
      image: UPLOAD_KIND_DEFAULT_MAX_BYTES.image,
      audio: UPLOAD_KIND_DEFAULT_MAX_BYTES.audio,
      video: UPLOAD_KIND_DEFAULT_MAX_BYTES.video,
      document: docMax,
    },
  };
}

/** Stored documents other than PDF are download-only: never rendered inline from our origin or the storage origin. */
export const isDownloadOnlyMime = (mime: string): boolean => {
  const f = formatFor(mime);
  return !!f && (f.kind === "midi" || (f.kind === "document" && f.ext !== "pdf"));
};

export const isDownloadOnlyKey = (key: string): boolean => {
  const m = /\.([a-z0-9]+)$/i.exec(key);
  const e = m?.[1].toLowerCase();
  return (
    !!e &&
    MEDIA_FORMATS.some(
      (f) =>
        (f.ext === e || (f.extraExts ?? []).includes(e)) &&
        (f.kind === "midi" || (f.kind === "document" && f.ext !== "pdf")),
    )
  );
};

/** Contained verifier hint for a document type: the declared format itself (exact), including full-byte UTF-8 text. */
export const documentProbeHint = (mime: string): string | undefined => {
  const f = formatFor(mime);
  return f && f.kind === "document" && f.doc ? f.ext : undefined;
};

/** Formats whose exact identity the contained verifier can prove. iWork bundles never report a specific app, so they are never provider-eligible. */
const IDENTITY_PROVABLE: ReadonlySet<string> = new Set(["pdf", "docx", "xlsx", "pptx", "doc", "xls", "ppt"]);

const FAMILY_OF: Record<string, string> = {
  pdf: "pdf",
  docx: "ooxml",
  xlsx: "ooxml",
  pptx: "ooxml",
  doc: "ole",
  xls: "ole",
  ppt: "ole",
};

/**
 * Provider-use eligibility for a stored document. Eligible only when the contained verifier returned a verified
 * report bound to this row whose identity.format EXACTLY equals the declared format (family alone is not enough).
 * Everything else (iWork, unverified, unavailable) is admitted and preserved but not eligible.
 * Never a guess from MIME, extension or magic bytes.
 */
export function documentProviderEligibility(
  contentType: string,
  md: { status?: string; kind?: string; identity?: { family?: string; format?: string | null } } | null | undefined,
): "eligible" | "unverified_identity" | "unsupported" {
  const f = formatFor(contentType);
  if (!f || f.kind !== "document") return "unsupported";
  // TXT and Markdown are both UTF-8 text. The contained full-byte verdict
  // proves text identity, not Markdown syntax or a page count.
  if (f.doc === "text")
    return md?.status === "verified" &&
      md.kind === "document" &&
      md.identity?.family === "text" &&
      md.identity.format === "utf8"
      ? "eligible"
      : "unverified_identity";
  if (!IDENTITY_PROVABLE.has(f.ext)) return "unverified_identity";
  const id = md?.identity;
  return md?.status === "verified" && md.kind === "document" && id?.format === f.ext && id.family === FAMILY_OF[f.ext]
    ? "eligible"
    : "unverified_identity";
}

/**
 * MIDI provider eligibility: only a verified, byte-bound report of kind "midi" whose identity is family "smf" / format "smf"
 * (SCC frozen protocol, lowercase) with a non-null midi.format (0|1|2), within the app cap. Never MIME, extension,
 * header-only pre-check, audio probe success or a duration.
 */
export function midiProviderEligibility(
  contentType: string,
  byteLength: number,
  md:
    | {
        status?: string;
        kind?: string;
        identity?: { family?: string; format?: string | null };
        midi?: { format?: number | null };
      }
    | null
    | undefined,
): "eligible" | "unverified_identity" | "unsupported" {
  const f = formatFor(contentType);
  if (!f || f.kind !== "midi") return "unsupported";
  const ok =
    md?.status === "verified" &&
    md.kind === "midi" &&
    md.identity?.family === "smf" &&
    md.identity.format === "smf" &&
    (md.midi?.format === 0 || md.midi?.format === 1 || md.midi?.format === 2) &&
    byteLength > 0 &&
    byteLength <= (f.maxBytes ?? 256_000);
  return ok ? "eligible" : "unverified_identity";
}
