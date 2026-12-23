// Byte-bound metadata contract v1. Codec parsing MUST happen outside the API
// process in a separately qualified contained worker. This file never invokes
// ffprobe, Docker, a shell, or a remote URL. A server-owned adapter is an
// integration seam, not evidence that containment is installed or qualified.
import { createHash } from "node:crypto";

export type MediaKind = "image" | "video" | "audio" | "document" | "midi";

// Explicit contained-admission hint routed to the worker: svg admission,
// document identity + page counting. The hint never substitutes for parsing.
export type MediaFormatHint =
  "svg" | "pdf" | "docx" | "xlsx" | "pptx" | "doc" | "xls" | "ppt" | "key" | "pages" | "numbers" | "txt" | "md";

// Verified container identity facts from the contained document child.
// family is the container family actually proven from bytes; format is the
// specific verified format, null when only the family (or nothing beyond
// magic) is provable - iWork bundles never report a specific app.
export type MediaDocumentIdentity = {
  family: "pdf" | "ooxml" | "ole" | "iwork" | "smf" | "text";
  format: "pdf" | "docx" | "xlsx" | "pptx" | "doc" | "xls" | "ppt" | "smf" | "utf8" | null;
};

// Bounded SMF structural facts from the contained probe. Both null when the
// walk could not verify the file (unknown: preserved, not dispatchable). No
// duration or timing is ever reported for MIDI.
export type MediaMidi = { format: 0 | 1 | 2 | null; trackCount: number | null };

// Structural animation verdict from the contained worker (GIF block walk,
// APNG acTL, WebP ANIM/ANMF). frameCount is null when the count was not
// determined; an absent animation field means the worker did not determine
// animation at all, NOT that the asset is still.
export type MediaAnimation = { animated: boolean; frameCount: number | null };

export type VerifiedMediaMetadata = {
  version: 1;
  status: "verified";
  sha256: string;
  byteLength: number;
  kind: MediaKind;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: { numerator: number; denominator: number } | null;
  hasAudio: boolean;
  // Additive v2 keys, optional so previously stored rows remain valid (jsonb
  // column, no migration). vector===true marks an admitted static SVG; only
  // then may width/height be null (no intrinsic size is not a zero size).
  // Positive decoder fact: alpha channel presence, not pixel opacity.
  // Absent means unknown, including old rows and structural-only parsers.
  hasAlpha?: boolean;
  animation?: MediaAnimation;
  vector?: boolean;
  // Additive v3 keys. Documents only: REQUIRED on a verified document report.
  // A positive int (1..100000) is an actual counted value (PDF page tree via
  // pikepdf/qpdf; PPTX ordered slide relationships resolved to existing
  // internal slide parts). null is unknown (encrypted/malformed/resource
  // failure): the upload is retained, and page-capped model dispatch
  // (e.g. Wan3 <=50 pages) requires non-null. identity carries verified
  // container identity facts; a non-null identity.format never contradicts
  // the admitted format (the worker rejects contradictions).
  pageCount?: number | null;
  identity?: MediaDocumentIdentity;
  // MIDI only: REQUIRED on a verified midi report; forbidden elsewhere.
  midi?: MediaMidi;
  probe: { protocol: "adsurf-contained-media-v1"; implementation: string; revision: string };
};

export type MediaMetadata =
  | VerifiedMediaMetadata
  | {
      version: 1;
      status: "unavailable" | "rejected";
      sha256: string;
      byteLength: number;
      reason:
        | "probe_unavailable"
        | "probe_failed"
        | "invalid_report"
        | "input_limit"
        | "probe_busy"
        | "probe_infrastructure_unavailable"
        | "content_rejected";
    };

export const MEDIA_PROBE_LIMITS = {
  maxBytes: 512 * 1024 * 1024,
  maxDurationSeconds: 1800,
  maxDimension: 8192,
  maxFps: 240,
  timeoutMs: 150_000,
} as const;

export class ProbeUnavailable extends Error {}

export class ProbeContentRejected extends Error {}

export type ContainedMediaProbe = {
  // Adapter identity supplied by reviewed server wiring, never an upload or
  // asset row. Implementation/revision pinning is the caller's qualification
  // responsibility; a string in a report does not prove containment.
  implementation: string;
  revision: string;
  inspectFile?(input: {
    chunks: AsyncIterable<Buffer>;
    sha256: string;
    byteLength: number;
    expectedKind: MediaKind;
    formatHint?: MediaFormatHint;
    signal: AbortSignal;
  }): Promise<unknown>;
  inspect(input: {
    bytes: Buffer;
    sha256: string;
    byteLength: number;
    expectedKind: MediaKind;
    formatHint?: MediaFormatHint;
    signal: AbortSignal;
  }): Promise<unknown>;
};

const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

function shape(x: unknown, keys: string[]): Record<string, unknown> {
  if (!plain(x) || Object.keys(x).some((k) => !keys.includes(k)) || keys.some((k) => !(k in x)))
    throw new Error("invalid metadata shape");
  return x;
}

const number = (x: unknown, min: number, max: number) =>
  typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;

const integer = (x: unknown, min: number, max: number) => number(x, min, max) && Number.isSafeInteger(x);
const tag = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);

// Strict normalized report, not raw ffprobe JSON. Unknown/null/nonfinite/
// missing values are rejected, never guessed from extensions or MIME.
export function parseMediaReport(
  raw: unknown,
  binding: { sha256: string; byteLength: number; kind: MediaKind; implementation: string; revision: string },
): VerifiedMediaMetadata {
  if (!["image", "video", "audio", "document", "midi"].includes(binding.kind)) throw new Error("invalid media kind");
  // Base keys are required; additive keys (animation, vector, pageCount) are
  // optional in the schema and validated when present. Anything else is still
  // a hard shape rejection.
  const REPORT_KEYS = [
    "version",
    "status",
    "sha256",
    "byteLength",
    "kind",
    "durationSeconds",
    "width",
    "height",
    "fps",
    "hasAudio",
    "probe",
  ];
  const OPTIONAL_KEYS = ["animation", "vector", "pageCount", "identity", "midi", "hasAlpha"];
  if (
    !plain(raw) ||
    Object.keys(raw).some((k) => !REPORT_KEYS.includes(k) && !OPTIONAL_KEYS.includes(k)) ||
    REPORT_KEYS.some((k) => !(k in raw))
  )
    throw new Error("invalid metadata shape");
  const m = raw as Record<string, unknown>;
  if (
    m.version !== 1 ||
    m.status !== "verified" ||
    m.sha256 !== binding.sha256 ||
    m.byteLength !== binding.byteLength ||
    m.kind !== binding.kind
  )
    throw new Error("metadata byte/kind binding mismatch");
  if (!/^[a-f0-9]{64}$/.test(binding.sha256) || !integer(binding.byteLength, 1, MEDIA_PROBE_LIMITS.maxBytes))
    throw new Error("invalid byte binding");
  const p = shape(m.probe, ["protocol", "implementation", "revision"]);
  if (
    p.protocol !== "adsurf-contained-media-v1" ||
    p.implementation !== binding.implementation ||
    p.revision !== binding.revision ||
    !tag(p.implementation) ||
    !tag(p.revision)
  )
    throw new Error("probe provenance mismatch");
  if (typeof m.hasAudio !== "boolean") throw new Error("invalid audio flag");
  if ("hasAlpha" in m && (binding.kind !== "image" || typeof m.hasAlpha !== "boolean"))
    throw new Error("invalid image alpha flag");
  if ("vector" in m && typeof m.vector !== "boolean") throw new Error("invalid vector flag");
  if ("pageCount" in m) {
    if (binding.kind !== "document") throw new Error("pageCount on non-document");
    if (m.pageCount !== null && !integer(m.pageCount, 1, 100000)) throw new Error("invalid page count");
  }

  if ("identity" in m) {
    if (binding.kind !== "document" && binding.kind !== "midi") throw new Error("identity on non-document/midi");
    const id = shape(m.identity, ["family", "format"]);
    if (!["pdf", "ooxml", "ole", "iwork", "smf", "text"].includes(String(id.family)))
      throw new Error("invalid identity family");
    if (
      id.format !== null &&
      !["pdf", "docx", "xlsx", "pptx", "doc", "xls", "ppt", "smf", "utf8"].includes(String(id.format))
    )
      throw new Error("invalid identity format");
    const famFormats: Record<string, string[]> = {
      pdf: ["pdf"],
      ooxml: ["docx", "xlsx", "pptx"],
      ole: ["doc", "xls", "ppt"],
      iwork: [],
      smf: ["smf"],
      text: ["utf8"],
    };
    if (id.format !== null && !(famFormats[String(id.family)] || []).includes(String(id.format)))
      throw new Error("identity family/format mismatch");
  }

  if ("midi" in m) {
    if (binding.kind !== "midi") throw new Error("midi on non-midi");
    const mid = shape(m.midi, ["format", "trackCount"]);
    if (mid.format !== null && ![0, 1, 2].includes(mid.format as number)) throw new Error("invalid smf format");
    if (mid.trackCount !== null && !integer(mid.trackCount, 1, 10000)) throw new Error("invalid track count");
    if ((mid.format === null) !== (mid.trackCount === null)) throw new Error("partial midi facts");
  }

  if ("animation" in m) {
    const a = shape(m.animation, ["animated", "frameCount"]);
    if (typeof a.animated !== "boolean") throw new Error("invalid animated flag");
    if (a.frameCount !== null && !integer(a.frameCount, 1, 100000)) throw new Error("invalid frame count");
    if (a.animated === true && (typeof a.frameCount !== "number" || a.frameCount < 2))
      throw new Error("animated frame count");
  }

  if (binding.kind === "document") {
    // Verified document: no timing, no dimensions, no audio; pageCount is
    // REQUIRED (positive int actual count, or null unknown) and image-only
    // additive keys must not appear. Facts only, never invented pages.
    if (m.durationSeconds !== null || m.fps !== null || m.hasAudio !== false)
      throw new Error("document timing must be null");
    if (m.width !== null || m.height !== null) throw new Error("document dimensions must be null");
    if (!("pageCount" in m)) throw new Error("document page count required");
    if (!("identity" in m)) throw new Error("document identity required");
    if ("animation" in m || "vector" in m || "midi" in m) throw new Error("document carries image/midi keys");
  } else if (binding.kind === "midi") {
    // Verified MIDI: no timing (never computed), no dimensions, no audio.
    // identity {family:'smf'} and midi {format, trackCount} are REQUIRED;
    // unknown structure = nulls, preserved but not dispatch-eligible.
    if (m.durationSeconds !== null || m.fps !== null || m.hasAudio !== false)
      throw new Error("midi timing must be null");
    if (m.width !== null || m.height !== null) throw new Error("midi dimensions must be null");
    if (!("identity" in m) || !("midi" in m)) throw new Error("midi identity/facts required");
    const id = m.identity as { family: string; format: string | null };
    if (id.family !== "smf") throw new Error("midi identity family must be smf");
    if ((id.format === "smf") !== ((m.midi as { format: number | null }).format !== null))
      throw new Error("midi identity/facts disagree");
    if ("animation" in m || "vector" in m || "pageCount" in m) throw new Error("midi carries image/document keys");
  } else if (binding.kind === "image") {
    if (m.durationSeconds !== null || m.fps !== null || m.hasAudio !== false)
      throw new Error("image timing must be null");
  } else if (!number(m.durationSeconds, 0.001, MEDIA_PROBE_LIMITS.maxDurationSeconds))
    throw new Error("invalid duration");

  if (binding.kind === "audio") {
    if (m.width !== null || m.height !== null || m.fps !== null || m.hasAudio !== true)
      throw new Error("invalid audio shape");
  } else if (binding.kind === "document" || binding.kind === "midi") {
    // shape fully checked above
  } else if (m.vector === true) {
    // An admitted static SVG may have no intrinsic size: null/null is honest
    // and the renderer falls back; it is never a zero size.
    if (!(
      (m.width === null && m.height === null) ||
      (integer(m.width, 1, MEDIA_PROBE_LIMITS.maxDimension) && integer(m.height, 1, MEDIA_PROBE_LIMITS.maxDimension))
    ))
      throw new Error("invalid vector dimensions");
  } else {
    if (!integer(m.width, 1, MEDIA_PROBE_LIMITS.maxDimension) || !integer(m.height, 1, MEDIA_PROBE_LIMITS.maxDimension))
      throw new Error("invalid dimensions");
  }

  if (binding.kind === "video") {
    const fps = shape(m.fps, ["numerator", "denominator"]);
    if (!integer(fps.numerator, 1, 1_000_000_000) || !integer(fps.denominator, 1, 1_000_000_000))
      throw new Error("invalid fps rational");
    if (!number((fps.numerator as number) / (fps.denominator as number), 0.001, MEDIA_PROBE_LIMITS.maxFps))
      throw new Error("fps out of range");
  }

  // Fresh JSON copy prevents an adapter retaining and mutating the accepted record.
  return JSON.parse(JSON.stringify(m)) as VerifiedMediaMetadata;
}

// Resource envelope, NOT user product policy: one parser per API process,
// <=512MiB input retained plus one <=512MiB adapter copy. If an adapter ignores
// cancellation the slot remains occupied until its promise settles; timeout
// never releases capacity behind still-running work. Cross-process worker
// admission must enforce its own global bound before registration.
let retainedProbeBytes = 0;
let activeProbes = 0;

export async function inspectMediaBytes(
  bytes: Buffer,
  kind: MediaKind,
  adapter?: ContainedMediaProbe,
  formatHint?: MediaFormatHint,
): Promise<MediaMetadata> {
  // Snapshot binds report to bytes that will be stored. The adapter gets its
  // own buffer; a buggy adapter cannot mutate the stored caller buffer.
  const digest = createHash("sha256").update(bytes).digest("hex");
  const base = { version: 1 as const, sha256: digest, byteLength: bytes.length };
  if (!integer(bytes.length, 1, MEDIA_PROBE_LIMITS.maxBytes))
    return { ...base, status: "rejected", reason: "input_limit" };
  if (!adapter || !tag(adapter.implementation) || !tag(adapter.revision))
    return { ...base, status: "unavailable", reason: "probe_unavailable" };
  if (activeProbes >= 1 || retainedProbeBytes + bytes.length > MEDIA_PROBE_LIMITS.maxBytes)
    return { ...base, status: "unavailable", reason: "probe_busy" };
  activeProbes++;
  retainedProbeBytes += bytes.length;
  let inspection: Promise<unknown> | undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error("probe deadline"));
        reject(new Error("probe deadline"));
      }, MEDIA_PROBE_LIMITS.timeoutMs);
    });
    inspection = Promise.resolve().then(() =>
      adapter.inspect({
        bytes: Buffer.from(bytes),
        sha256: digest,
        byteLength: bytes.length,
        expectedKind: kind,
        formatHint,
        signal: controller.signal,
      }),
    );
    const release = () => {
      activeProbes--;
      retainedProbeBytes -= bytes.length;
    };
    inspection.then(release, release);
    const raw = await Promise.race([inspection, timeout]);
    try {
      return parseMediaReport(raw, {
        sha256: digest,
        byteLength: bytes.length,
        kind,
        implementation: adapter.implementation,
        revision: adapter.revision,
      });
    } catch {
      return { ...base, status: "rejected", reason: "invalid_report" };
    }
  } catch (error) {
    if (error instanceof ProbeContentRejected) return { ...base, status: "rejected", reason: "content_rejected" };
    return { ...base, status: "unavailable", reason: "probe_infrastructure_unavailable" };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort(new Error("probe complete"));
  }
}

// File-backed compose uses the SAME process probe admission as byte uploads.
// The server-owned reader binds every pass to the same open inode and digest.
export async function inspectMediaFile(
  file: { byteLength: number; sha256: string; chunks(signal: AbortSignal): AsyncIterable<Buffer> },
  kind: MediaKind,
  adapter?: ContainedMediaProbe,
  outer?: AbortSignal,
  formatHint?: MediaFormatHint,
): Promise<MediaMetadata> {
  const base = { version: 1 as const, sha256: file.sha256, byteLength: file.byteLength };
  if (!integer(file.byteLength, 1, MEDIA_PROBE_LIMITS.maxBytes))
    return { ...base, status: "rejected", reason: "input_limit" };
  if (!adapter?.inspectFile || !tag(adapter.implementation) || !tag(adapter.revision))
    return { ...base, status: "unavailable", reason: "probe_unavailable" };
  if (activeProbes >= 1 || retainedProbeBytes + file.byteLength > MEDIA_PROBE_LIMITS.maxBytes)
    return { ...base, status: "unavailable", reason: "probe_busy" };
  activeProbes++;
  retainedProbeBytes += file.byteLength;
  const controller = new AbortController();
  const abort = () => controller.abort(outer?.reason);
  outer?.addEventListener("abort", abort, { once: true });
  if (outer?.aborted) abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("probe deadline"));
      }, MEDIA_PROBE_LIMITS.timeoutMs);
    });
    started = true;
    const inspection = Promise.resolve().then(() =>
      adapter.inspectFile!({
        chunks: file.chunks(controller.signal),
        sha256: file.sha256,
        byteLength: file.byteLength,
        expectedKind: kind,
        formatHint,
        signal: controller.signal,
      }),
    );
    const release = () => {
      activeProbes--;
      retainedProbeBytes -= file.byteLength;
    };
    inspection.then(release, release);
    const raw = await Promise.race([inspection, timeout]);
    try {
      return parseMediaReport(raw, {
        ...base,
        kind,
        implementation: adapter.implementation,
        revision: adapter.revision,
      });
    } catch {
      return { ...base, status: "rejected", reason: "invalid_report" };
    }
  } catch (e) {
    return {
      ...base,
      status: e instanceof ProbeContentRejected ? "rejected" : "unavailable",
      reason: e instanceof ProbeContentRejected ? "content_rejected" : "probe_infrastructure_unavailable",
    };
  } finally {
    if (!started) {
      activeProbes--;
      retainedProbeBytes -= file.byteLength;
    }

    if (timer) clearTimeout(timer);
    outer?.removeEventListener("abort", abort);
    controller.abort();
  }
}

// Public metadata never includes host paths, raw parser logs, executable args,
// cookies or private storage keys. Unknown legacy rows stay explicitly unknown.
export function mediaMetadataDto(value: unknown): MediaMetadata | null {
  if (!plain(value)) return null;
  if (value.status === "verified" && plain(value.probe)) {
    try {
      return parseMediaReport(value, {
        sha256: String(value.sha256),
        byteLength: value.byteLength as number,
        kind: value.kind as MediaKind,
        implementation: String(value.probe.implementation),
        revision: String(value.probe.revision),
      });
    } catch {
      return null;
    }
  }

  try {
    const m = shape(value, ["version", "status", "sha256", "byteLength", "reason"]);
    if (
      m.version !== 1 ||
      !["unavailable", "rejected"].includes(String(m.status)) ||
      typeof m.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(m.sha256) ||
      !integer(m.byteLength, 0, Number.MAX_SAFE_INTEGER) ||
      ![
        "probe_unavailable",
        "probe_failed",
        "invalid_report",
        "input_limit",
        "probe_busy",
        "probe_infrastructure_unavailable",
        "content_rejected",
      ].includes(String(m.reason))
    )
      return null;
    return JSON.parse(JSON.stringify(m)) as MediaMetadata;
  } catch {
    return null;
  }
}

// Seedance-specific pre-submit checks. Does NOT enable gated roles. Limits
// verified against https://docs.kie.ai/market/bytedance/seedance-2-5 on Nov 5.
// Video capability remains gated until reference-duration price binding is integrated.
export function seedanceReferenceIssues(values: unknown[], kind: "video" | "audio"): string[] {
  const issues: string[] = [];
  if (values.length > 10) issues.push("reference_count_exceeded");
  let duration = 0;
  for (const value of values) {
    const m = mediaMetadataDto(value);
    if (!m || m.status !== "verified" || m.kind !== kind) {
      issues.push("media_metadata_unverified");
      continue;
    }

    const seconds = m.durationSeconds!;
    if (seconds < 2 || seconds > 30) issues.push("reference_duration_out_of_range");
    duration += seconds;
    if (kind === "video") {
      if (m.byteLength > 200_000_000) issues.push("reference_size_exceeded");
      const rate = m.fps!.numerator / m.fps!.denominator;
      if (rate < 24 || rate > 60) issues.push("reference_fps_out_of_range");
      const width = m.width!,
        height = m.height!,
        ratio = width / height,
        pixels = width * height;
      if (
        width < 300 ||
        width > 6000 ||
        height < 300 ||
        height > 6000 ||
        ratio < 0.4 ||
        ratio > 2.5 ||
        pixels < 409600 ||
        pixels > 927408
      )
        issues.push("reference_resolution_out_of_range");
    } else if (m.byteLength > 15_000_000) issues.push("reference_size_exceeded");
  }

  if (duration > 30) issues.push("reference_total_duration_exceeded");
  return [...new Set(issues)];
}

export type MediaAssetBinding = {
  kind: string;
  sizeBytes: number;
  contentSha256: string | null;
  mediaMetadata: unknown;
};

// A stored report never attests to itself. Missing immutable digest or any row
// mismatch makes verified metadata unavailable to DTOs and role eligibility.
export function assetMediaMetadata(asset: MediaAssetBinding): MediaMetadata | null {
  const m = mediaMetadataDto(asset.mediaMetadata);
  if (!m || !asset.contentSha256 || m.sha256 !== asset.contentSha256 || m.byteLength !== asset.sizeBytes) return null;
  if (m.status === "verified" && m.kind !== asset.kind) return null;
  return m;
}
