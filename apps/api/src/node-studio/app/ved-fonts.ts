import { fenceVedAccountMutation } from "../ved-account-deletion-fence.js";
// app/ved-fonts.ts - VED owned declared-font application functions (HIS arch B,
// checkpoint5 resolution). Bounded SERVER-SIDE acquisition through the actual
// family resolver surface (Google CSS2), persisted as immutable verified bytes
// owned by the user; UI and worker register/read ONLY these owned bytes. The
// client supplies a structured selection (family/exact weight/style/subset +
// authorized workflow/node) - never a URL, never its own bytes, never a digest
// claim. No arbitrary user font-upload feature; bundled TTF/OTF keep their
// separate pinned shipped path.
//
// Storage model (schema split per HIS correction): immutable owned CONTENT
// (studio_ved_font_contents, owner-scoped dedup by server-computed sha256, no
// workflow cascade) + FACE/DECLARATION refs (studio_ved_font_refs, cascades
// with its workflow only). Content bytes share the SAME per-user storage
// entitlement as media via withStorageQuota -> computeUserStorageUsage under
// the same pg_advisory_xact_lock serialization; beforeUserLock/license-first
// order preserved.
//
// Explicit numeric policy (ved-render-bounds.md mirrors these; they are
// policy constants, not silent scope reductions):
//   - 16 MiB compressed per subset (received stream bound, enforced BEFORE
//     buffering)
//   - 64 MiB declared decompressed sfnt size per subset (expansion bound)
//   - 256 KiB stylesheet bound
//   - 10s per-fetch timeout; redirects rejected
// Rights: per-face license/redistribution terms are recorded when the CSS
// carries them; Google CSS2 subset blocks do NOT embed a license notice, so
// `license` stays null and the rights gap is reported, never papered over.
import { createHash, randomUUID } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  studioVideoEditProjects,
  studioMarketplacePublications,
  studioVedFontAcquireAttempts,
  studioVedFontContents,
  studioVedFontPublicationPins,
  studioVedFontJobPins,
  studioVedFontRefs,
  studioVedRenderJobs,
  studioWorkflows,
} from "../../db/node-studio-schema.js";
import {
  accessError,
  accessFor,
  canRun,
  canView,
  isAdminUser,
  loadWorkflow,
  requireNotSuspended,
  type SessionUser,
} from "../access.js";
import { lockWorkflowForOutput, withStorageQuota } from "../execution.js";
import { putBytes, deleteObject, studioStorage } from "../storage.js";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { StudioError } from "../types.js";
import { vedHistoryFontContentHeld } from "../ved-history.js";
import type { StudioAppDeps } from "./deps.js";

// Explicit policy constants: SINGLE SOURCE is opencut-core/platform/
// ved-render-bounds.ts (API + worker + page import the same numbers).
import {
  VED_MAX_FONT_BYTES,
  VED_MAX_FONT_EXPANDED_BYTES,
  VED_MAX_FONT_STYLESHEET_BYTES,
  VED_MAX_FONT_SUBSETS_PER_FACE,
} from "opencut-core/platform/ved-render-bounds";
export const VED_FONT_MAX_COMPRESSED_BYTES = VED_MAX_FONT_BYTES;
export const VED_FONT_MAX_EXPANDED_BYTES = VED_MAX_FONT_EXPANDED_BYTES;
export const VED_FONT_MAX_STYLESHEET_BYTES = VED_MAX_FONT_STYLESHEET_BYTES;
const FETCH_TIMEOUT_MS = 10_000;

function bad(msg: string): never {
  throw new StudioError(400, "invalid_request", msg);
}

function upstream(msg: string): never {
  throw new StudioError(502, "font_acquisition_failed", msg);
}

// ---------------------------------------------------------------------------
// Input validation: structured selection only.
// ---------------------------------------------------------------------------
const FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 '\-+]{0,63}$/;
const SUBSET_RE = /^[a-z][a-z0-9-]{0,31}$/;

export type VedFontSelection = { family: string; weight: number; style: "normal" | "italic"; subset: string | null };

function parseSelection(body: any): VedFontSelection {
  const family = typeof body?.family === "string" ? body.family.trim() : "";
  if (!FAMILY_RE.test(family)) bad("フォントファミリ名が不正です。");
  const weight = Number(body?.weight);
  if (!Number.isInteger(weight) || weight < 1 || weight > 1000) bad("フォントウェイトが不正です。");
  const style = body?.style;
  if (style !== "normal" && style !== "italic") bad("フォントスタイルが不正です。");
  // Subset is OPTIONAL: omitted acquires every subset block the server
  // resolves for the face (full parity with the UI's declared-asset model);
  // supplied restricts to that one subset.
  const rawSubset = body?.subset;
  let subset: string | null = null;
  if (rawSubset != null) {
    subset = typeof rawSubset === "string" ? rawSubset.trim() : "";
    if (!SUBSET_RE.test(subset)) bad("フォントサブセットが不正です。");
  }

  return { family, weight, style, subset };
}

// ---------------------------------------------------------------------------
// WOFF2 container validation (HIS: magic alone insufficient). Bounded
// structural validation over the fully-bounded received buffer: signature,
// header/file length, declared sfnt/decompressed size, table count/offset/
// range consistency, metadata/private block bounds; collections and other
// containers rejected explicitly. The browser/worker FontFace parse remains
// the final acceptance gate on each surface (registration is verified there
// by the face's own loaded promise, never by document.fonts.check).
// ---------------------------------------------------------------------------
const WOFF2_HEADER_LEN = 48;
const TT_COLLECTION_FLAVOR = 0x74746366; // 'ttcf'

// Known sfnt tags in WOFF2 directory order (indices 0-62; 63 = raw tag follows).
const WOFF2_KNOWN_TAGS = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
];

const GLYF_INDEX = 10,
  LOCA_INDEX = 11;

// base128 variable-length uint32 (WOFF2 spec sec. 4): at most 5 bytes,
// high bit = continuation, no leading zero bytes allowed.
function readBase128(buf: Buffer, pos: number, end: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (pos + i >= end) bad("フォントのテーブル目録が破損しています。");
    const b = buf[pos + i];
    if (i === 0 && b === 0x80) bad("フォントのテーブル目録が破損しています。");
    value = (value << 7) | (b & 0x7f);
    if (!(b & 0x80)) return { value, next: pos + i + 1 };
  }

  bad("フォントのテーブル目録が破損しています。");
}

import { reconstructWoff2Sfnt, Woff2ReconstructError, type Woff2TableEntry } from "./woff2-reconstruct.js";
import {
  extractFontRights,
  FontNoticeError,
  qualifyGoogleFontNotices,
  type FontNoticeIO,
  type FontRightsRecord,
} from "./ved-font-notices.js";
import { GOOGLE_FONT_NOTICE_CATALOG } from "./ved-font-notice-catalog.js";

// Rights acceptance is NOT a metadata substring match (HIS v17/v18 license
// findings): acquisition resolves the family's authoritative upstream
// license + complete notice inventory from the PINNED google/fonts tree
// (LIC ved-font-notices + ved-font-notice-catalog), requires recognized
// license metadata plus copyright evidence, and binds the full readable
// artifact to the exact content digest. Anything unresolved fails closed
// with 422 font_notice_unresolved - never a silent allow, never a family
// substitution.

export function validateWoff2Container(buf: Buffer): { expandedBytes: number; rights: FontRightsRecord[] } {
  if (buf.length < WOFF2_HEADER_LEN) bad("フォントデータが短すぎます。");
  if (buf.readUInt32BE(0) !== 0x774f4632) bad("WOFF2 ではないフォント形式です。"); // 'wOF2'
  const flavor = buf.readUInt32BE(4);
  if (flavor === TT_COLLECTION_FLAVOR) bad("フォントコレクションは受け付けられません。");
  const length = buf.readUInt32BE(8);
  if (length !== buf.length) bad("フォントデータの長さが一致しません。");
  const numTables = buf.readUInt16BE(12);
  if (numTables === 0) bad("フォントにテーブルがありません。");
  // totalSfntSize (offset 16) is REFERENCE-ONLY per spec sec. 3.2 (a decoder
  // MUST NOT reject on mismatch; reconstructed size can differ substantially
  // with glyf/loca transforms). It is recorded as provenance, never used as
  // an expansion bound. The enforceable ceilings are: (a) the hard output
  // cap on the real Brotli decompression below, and (b) the directory-walked
  // sum of per-table origLength (the reconstructed table payload), both
  // bounded by VED_MAX_FONT_EXPANDED_BYTES.
  const totalSfntSize = buf.readUInt32BE(16);
  const totalCompressedSize = buf.readUInt32BE(20);
  const metaOffset = buf.readUInt32BE(28);
  const metaLength = buf.readUInt32BE(32);
  const metaOrigLength = buf.readUInt32BE(36);
  const privOffset = buf.readUInt32BE(40);
  const privLength = buf.readUInt32BE(44);

  // FULL directory parse (parser boundary, HIS arch B): every entry's tag,
  // transform version and base128 lengths, with per-entry range consistency.
  // Directory size is NOT a fixed 20 bytes/entry (tags/lengths are variable),
  // so the directory end is computed by walking, not by multiplication.
  let pos = WOFF2_HEADER_LEN;
  let expectedStoredBytes = 0; // sum of per-table stored lengths in the stream
  let reconstructedPayload = 0; // sum of per-table origLength (first-pass bound only)
  const tableEntries: Woff2TableEntry[] = [];
  for (let i = 0; i < numTables; i++) {
    if (pos >= buf.length) bad("フォントのテーブル目録が破損しています。");
    const flags = buf[pos++];
    const tagIndex = flags & 0x3f;
    const transformVersion = (flags >> 6) & 0x03;
    let tag: string;
    if (tagIndex === 0x3f) {
      if (pos + 4 > buf.length) bad("フォントのテーブル目録が破損しています。");
      tag = buf.subarray(pos, pos + 4).toString("latin1");
      pos += 4;
    } else {
      if (tagIndex >= WOFF2_KNOWN_TAGS.length) bad("フォントのテーブルタグが不正です。");
      tag = WOFF2_KNOWN_TAGS[tagIndex];
    }

    // Transform semantics (HIS v16 group 2 - this was REVERSED): for glyf
    // and loca, transformVersion 0 MEANS the transform is applied and 3 is
    // the null transform; versions 1-2 are reserved and rejected. For hmtx,
    // 0 is null and 1 is the (valid) metrics transform; other tables must
    // carry version 0 (null).
    let transformed: boolean;
    if (tagIndex === GLYF_INDEX || tagIndex === LOCA_INDEX) {
      if (transformVersion === 1 || transformVersion === 2) bad("フォントの変換指定が不正です。");
      transformed = transformVersion === 0;
    } else if (tag === "hmtx") {
      if (transformVersion > 1) bad("フォントの変換指定が不正です。");
      transformed = transformVersion === 1;
    } else {
      if (transformVersion !== 0) bad("フォントの変換指定が不正です。");
      transformed = false;
    }

    const orig = readBase128(buf, pos, buf.length);
    pos = orig.next;
    if (orig.value > VED_FONT_MAX_EXPANDED_BYTES) bad("フォントテーブルが大きすぎます。");
    reconstructedPayload += orig.value;
    if (reconstructedPayload > VED_FONT_MAX_EXPANDED_BYTES) bad("フォントの展開サイズが上限を超えています。");
    let stored = orig.value;
    if (transformed) {
      const tl = readBase128(buf, pos, buf.length);
      pos = tl.next;
      if (tl.value > VED_FONT_MAX_EXPANDED_BYTES) bad("フォントテーブルが大きすぎます。");
      // loca with a null transform stores nothing.
      stored = tagIndex === LOCA_INDEX && tl.value === 0 ? 0 : tl.value;
    }

    tableEntries.push({
      tag,
      transformed,
      origLength: orig.value,
      storedLength: stored,
      streamOffset: expectedStoredBytes,
    });
    expectedStoredBytes += stored;
  }

  const directoryEnd = pos;
  if (directoryEnd + totalCompressedSize > buf.length) bad("フォントの圧縮データが範囲外です。");
  if (metaLength > 0 && (metaOffset < directoryEnd || metaOffset + metaLength > buf.length)) {
    bad("フォントのメタデータが範囲外です。");
  }

  if (metaOrigLength > VED_FONT_MAX_EXPANDED_BYTES) bad("フォントのメタデータが大きすぎます。");
  if (privLength > 0 && (privOffset < directoryEnd || privOffset + privLength > buf.length)) {
    bad("フォントのプライベートブロックが範囲外です。");
  }

  // ACTUAL EXPANSION BUDGET (HIS: parser/sanitizer acceptance + real
  // expansion accounting): fully decompress the Brotli font-data stream with
  // a hard output ceiling and require the decompressed length to EQUAL the
  // directory-declared stored bytes (WOFF2 sec. 5: the stream is the exact
  // concatenation of stored table data). A corrupt stream, a lying header,
  // or a decompression bomb fails acquisition - before any browser/worker
  // ever sees the bytes.
  const compressed = buf.subarray(directoryEnd, directoryEnd + totalCompressedSize);
  let decompressed: Buffer;
  try {
    decompressed = brotliDecompressSync(compressed, { maxOutputLength: VED_FONT_MAX_EXPANDED_BYTES } as any);
  } catch {
    bad("フォントデータの展開に失敗しました。");
  }

  if (decompressed.length !== expectedStoredBytes) bad("フォントの展開サイズが目録と一致しません。");

  // REAL bounded reconstruction (HIS v16 group 2): inverse-transform
  // glyf/loca (transform version 0) and hmtx (version 1), pass through
  // every null-transformed table, and reassemble the sfnt with recomputed
  // checksums and the head checkSumAdjustment fixup - all bounds-checked,
  // all allocations sized from validated counts, everything inconsistent
  // failing CLOSED. CONSUMER CONTRACT (HIS v18 caveat, stated honestly):
  // the CONSUMED artifact is the original WOFF2 - the browser/worker
  // decodes it internally, never our re-encoded sfnt, which is discarded.
  // The reconstruction is therefore (a) a STRUCTURAL VALIDATION oracle:
  // the bytes decode to a well-formed font, and (b) one of two size
  // estimates. The other estimate is the directory-declared original sfnt
  // size (12 + 16*numTables + sum(pad4(origLength))): per spec a
  // reconstructed glyf may differ from its origLength in EITHER direction,
  // so neither estimate alone is the truth. The expansion bound charged to
  // quota/memory policy is the MAX of the two - conservative for both
  // under- and over-declaring producers. What this does NOT claim: full
  // OpenType sanitization of passthrough tables, or a direct measurement
  // of browser-internal decode memory (not observable server-side).
  let reconstructedBytes: number;
  try {
    reconstructedBytes = reconstructWoff2Sfnt(
      decompressed,
      tableEntries,
      flavor,
      VED_FONT_MAX_EXPANDED_BYTES,
    ).expandedBytes;
  } catch (e) {
    if (e instanceof Woff2ReconstructError) bad("フォントの内部構造を復元できません。");
    throw e;
  }

  const declaredSfntBytes = 12 + 16 * numTables + tableEntries.reduce((sum, t) => sum + ((t.origLength + 3) & ~3), 0);
  const expandedBytes = Math.max(reconstructedBytes, declaredSfntBytes);
  if (expandedBytes > VED_FONT_MAX_EXPANDED_BYTES) bad("フォントの展開サイズが上限を超えています。");

  // Rights/provenance evidence from the (never-transformed) name table:
  // LOSSLESS bounded extraction of every rights/copyright record (LIC
  // extractFontRights - no swap16 mutation, no 2000-char truncation).
  // A missing name table is EMPTY evidence; the upstream qualification
  // below fails closed without copyright evidence.
  let rights: FontRightsRecord[] = [];
  const nameEntry = tableEntries.find((t) => t.tag === "name" && !t.transformed);
  if (nameEntry && nameEntry.origLength <= 1024 * 1024) {
    rights = extractFontRights(
      decompressed.subarray(nameEntry.streamOffset, nameEntry.streamOffset + nameEntry.storedLength),
    );
  }

  return { expandedBytes, rights };
}

// ---------------------------------------------------------------------------
// Bounded fetch helpers. Redirects are rejected (redirect: "manual"); only
// the two server-pinned hosts are reachable, and the subset URL is accepted
// ONLY as parsed from the stylesheet we fetched ourselves.
// ---------------------------------------------------------------------------
const CSS2_HOST = "fonts.googleapis.com";
const FONT_HOST = "fonts.gstatic.com";
// Server-controlled content negotiation: a current-Chrome UA makes the CSS2
// API answer with woff2 blocks. The received container is still validated
// structurally above; the UA is negotiation, never proof.
const CSS2_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

async function fetchBounded(url: URL, maxBytes: number, headers: Record<string, string>): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "manual", headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    upstream("フォント配信元に接続できませんでした。");
  }

  if (res.status >= 300 && res.status < 400) upstream("フォント配信元のリダイレクトは受け付けられません。");
  if (!res.ok) upstream("フォント配信元がエラーを返しました。");
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) upstream("フォントデータが上限を超えています。");
  if (!res.body) upstream("フォントデータを読み取れませんでした。");
  // Stream with a hard byte bound BEFORE buffering completes.
  const reader = (res.body as unknown as ReadableStream<Uint8Array>).getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* best effort */
      }

      upstream("フォントデータが上限を超えています。");
    }

    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks, total);
}

// Notice document reader (LIC integration): a SEPARATE bounded fetcher for
// the pinned google/fonts upstream tree - raw.githubusercontent.com ONLY,
// HTTPS, no credentials, redirects refused, 256 KiB streamed cap, real
// timeout. The acquisition fetcher above is NOT broadened. Responses are
// cached by exact URL (the URL embeds the pinned tree revision), so every
// unicode subset of one family shares ONE set of upstream document reads;
// the cache is bounded, holds no binary font data and never caches failures.
const NOTICE_DOC_HOST = "raw.githubusercontent.com";
const NOTICE_DOC_MAX_BYTES = 256 * 1024;
const NOTICE_DOC_CACHE_MAX_ENTRIES = 512;
const noticeDocCache = new Map<string, Promise<Uint8Array>>();

async function fetchNoticeDocument(url: string, maxBytes: number): Promise<Uint8Array> {
  const cached = noticeDocCache.get(url);
  if (cached) return cached;
  const pending = (async (): Promise<Uint8Array> => {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== NOTICE_DOC_HOST || u.username || u.password || u.port) {
      throw new FontNoticeError("notice document host is not the pinned upstream host");
    }

    let res: Response;
    try {
      res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (e) {
      if (e instanceof FontNoticeError) throw e;
      throw new FontNoticeError("notice document source unreachable");
    }

    if (res.status >= 300 && res.status < 400) throw new FontNoticeError("notice document redirects are not accepted");
    if (!res.ok) throw new FontNoticeError(`notice document source returned ${res.status}`);
    const cap = Math.min(maxBytes, NOTICE_DOC_MAX_BYTES);
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > cap) throw new FontNoticeError("notice document exceeds the supported size");
    if (!res.body) throw new FontNoticeError("notice document unreadable");
    const reader = (res.body as unknown as ReadableStream<Uint8Array>).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        try {
          await reader.cancel();
        } catch {
          /* best effort */
        }

        throw new FontNoticeError("notice document exceeds the supported size");
      }

      chunks.push(value);
    }

    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }

    return out;
  })();
  noticeDocCache.set(url, pending);
  if (noticeDocCache.size > NOTICE_DOC_CACHE_MAX_ENTRIES) noticeDocCache.clear(); // bounded; documents re-resolve on demand
  pending.catch(() => {
    if (noticeDocCache.get(url) === pending) noticeDocCache.delete(url);
  });
  return pending;
}

const fontNoticeIO: FontNoticeIO = {
  fetchBytes: fetchNoticeDocument,
  sha256: async (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
};

// Server-identifiable COMPLETE notice artifact (HIS v20 integrated review,
// LIC finding 1): the ONLY string treated as a complete notice is the
// deterministic artifact text qualifyGoogleFontNotices produces - strict
// header schema, the content digest bound to the checked row, and the
// canonical full-terms section. ANY other non-empty value (legacy truncated
// URL, legacy name 13/14 snippet) is NOT complete: acquire dedup migrates
// it under owner locks, and save/render/copy/publication refuse it
// truthfully (409 font_reacquire_required). Nonempty never means complete.
const COMPLETE_NOTICE_HEADER_RE =
  /^Font: [^\n]+\nAcquired content SHA-256: ([0-9a-f]{64})\nOriginal font bytes are distributed unchanged\.\nLicense: (OFL-1\.1|Apache-2\.0|UFL-1\.0)\nSource: https:\/\/fonts\.gstatic\.com\/[^\n]+\nGoogle Fonts revision: [0-9a-f]{40}\nDirectory: (?:ofl|apache|ufl)\/[^\n]+$/;

export function isCompleteFontNoticeArtifact(license: string | null | undefined, expectedSha256: string): boolean {
  if (!license) return false;
  const headerEnd = license.indexOf("\n\n");
  const m = COMPLETE_NOTICE_HEADER_RE.exec(headerEnd === -1 ? license : license.slice(0, headerEnd));
  if (!m || m[1] !== expectedSha256) return false;
  return license.includes(`\n\n===== ${m[2]}.txt =====\n`);
}

// Server-constructed CSS2 request (client never supplies a URL).
function css2UrlFor(sel: VedFontSelection): URL {
  const axis = sel.style === "italic" ? `1,${sel.weight}` : `0,${sel.weight}`;
  const u = new URL(`https://${CSS2_HOST}/css2`);
  u.searchParams.set("family", `${sel.family}:ital,wght@${axis}`);
  u.searchParams.set("display", "swap");
  return u;
}

// Parse the stylesheet's @font-face blocks and select every block matching
// the requested family/style/weight (restricted to one subset when given).
// Subset identity comes from the CSS2 `/* subset */` comment convention; a
// block without a subset comment is never selected.
function selectFaceBlocks(
  css: string,
  sel: VedFontSelection,
): Array<{ subset: string; url: URL; unicodeRange: string }> {
  const out: Array<{ subset: string; url: URL; unicodeRange: string }> = [];
  const blockRe = /\/\*\s*([a-z0-9-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(css)) !== null) {
    const subset = m[1];
    const body = m[2];
    if (sel.subset !== null && subset !== sel.subset) continue;
    const fam = /font-family:\s*'([^']+)'/.exec(body)?.[1];
    const sty = /font-style:\s*(\w+)/.exec(body)?.[1];
    const wgt = /font-weight:\s*(\d+)/.exec(body)?.[1];
    if (fam !== sel.family || sty !== sel.style || Number(wgt) !== sel.weight) continue;
    const src = /src:\s*url\((https:\/\/[^)\s]+)\)\s*format\('woff2'\)/.exec(body)?.[1];
    if (!src) continue;
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? null;
    let url: URL;
    try {
      url = new URL(src);
    } catch {
      continue;
    }

    // Strict parsed host policy: only the pinned font host over HTTPS.
    if (url.protocol !== "https:" || url.hostname !== FONT_HOST) continue;
    out.push({ subset, url, unicodeRange: range ?? "" });
  }

  if (out.length === 0) upstream("指定されたフォント面が配信元に見つかりませんでした。");
  return out;
}

// ---------------------------------------------------------------------------
// Access gate: acquisition/declaration mutates project state -> owner write
// gate, mirroring the render route's WRITE gate (app/video-edit.ts v3 point 6).
// ---------------------------------------------------------------------------
async function requireVedFontWriteAccess(user: SessionUser, workflowId: string) {
  await requireNotSuspended(user.id);
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id && !isAdminUser(user)) {
    throw new StudioError(403, "forbidden", "このワークフローを編集する権限がありません。");
  }

  return workflow;
}

// Immutable attempt-owned object key (HIS v15 checkpoint caution 3): the
// key a single acquire attempt writes is ALSO the committed row's final
// key. Bytes are durable before the commit transaction; the row activates
// only after that; a failed/ambiguous commit deletes ONLY this attempt's
// unreferenced key. There is NO canonical digest key and NO post-commit
// copy - so no missing-object window and no shared-key rollback hazard.
// Keys need not be digest-named: identity is the row + its digest column.
function fontAttemptKey(userId: string, attemptId: string): string {
  return `studio-ved-fonts/${userId}/f/${attemptId}.woff2`;
}

// ---------------------------------------------------------------------------
// POST acquire: bounded server-side acquisition -> immutable owned content +
// declaration ref, staged atomically with cleanup of uncommitted objects.
// ---------------------------------------------------------------------------
export async function acquireVedFont(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  body: unknown,
) {
  const sel = parseSelection(body);
  await requireVedFontWriteAccess(user, workflowId);

  // 1. Server-owned acquisition: fetch the server-constructed stylesheet ONCE,
  //    resolve only the expected matching blocks, then stream/validate/hash
  //    each subset under hard per-subset bounds (16 MiB compressed, 64 MiB
  //    declared expansion). Every block gets its own owned content row.
  const css = (await fetchBounded(css2UrlFor(sel), VED_FONT_MAX_STYLESHEET_BYTES, { "user-agent": CSS2_UA })).toString(
    "utf8",
  );
  const blocks = selectFaceBlocks(css, sel);
  if (blocks.length > VED_MAX_FONT_SUBSETS_PER_FACE) bad("フォントサブセット数が上限を超えています。"); // absurd-input guard

  const assets: Array<{
    contentId: string;
    sha256: string;
    url: string;
    subset: string;
    unicodeRange: string | null;
    sizeBytes: number;
    expandedBytes: number;
    license: string | null;
    noticeUrl: string;
  }> = [];

  for (const block of blocks) {
    const bytes = await fetchBounded(block.url, VED_FONT_MAX_COMPRESSED_BYTES, {});
    const { expandedBytes, rights } = validateWoff2Container(bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const sourceUrl = block.url.toString();
    // Notice qualification BEFORE any upload/commit (LIC integration, HIS
    // v17/v18 license acceptance): resolve the family's authoritative
    // upstream license + complete notice inventory from the PINNED
    // google/fonts tree, require recognized license metadata plus
    // copyright evidence, and bind the full readable artifact (binary
    // rights + complete documents, digest-bound) to THIS content. A
    // recognized license conflict between the binary and the family
    // metadata, an unknown family, or any unreadable document fails
    // closed - never a URL-only inference, never a silent substitution.
    let license: string;
    try {
      const artifact = await qualifyGoogleFontNotices({
        family: sel.family,
        sourceUrl,
        contentSha256: sha256,
        rights,
        catalog: GOOGLE_FONT_NOTICE_CATALOG,
        io: fontNoticeIO,
      });
      license = artifact.text;
    } catch (e) {
      if (e instanceof FontNoticeError) {
        throw new StudioError(
          422,
          "font_notice_unresolved",
          "このフォントのライセンス・著作権表示を確認できないため取得できません。",
        );
      }

      throw e;
    }

    // 2. Attempt-owned object: write ONLY this attempt's immutable key;
    //    on commit the row points at THE SAME key (no post-commit copy, no
    //    canonical key - HIS v15 checkpoint caution 3).
    const attemptId = randomUUID();
    const objectKey = fontAttemptKey(user.id, attemptId);
    // Durable attempt manifest (HIS v16 group 3): registered BEFORE the
    // upload so the orphan reconciler never has to infer attempt state from
    // object age. Pending = the reconciler must not touch this key.
    await db.transaction(async (tx: any) => {
      await fenceVedAccountMutation(tx, user.id);
      await tx.insert(studioVedFontAcquireAttempts).values({
        attemptId,
        userId: user.id,
        objectKey,
        status: "pending",
      });
    });
    let staged = false;
    let contentId = "";
    let supersededKey: string | null = null;
    let assetLicense: string | null = license;
    try {
      await putBytes(objectKey, bytes, "font/woff2");
      staged = true;
      // ONE atomic commit: content upsert AND declaration ref inside the
      // same transaction, lock order user advisory (withStorageQuota) ->
      // workflow (lockWorkflowForOutput) - the SAME order the delete route
      // uses, so acquire/delete can never deadlock or interleave a
      // tombstone between dedup and ref insert.
      const committed = await withStorageQuota(
        deps.billing,
        user.id,
        bytes.length,
        async (tx) => {
          // Attempt-ownership CAS at COMMIT ADMISSION (HIS v17 defect 2):
          // this transaction may only bind content/ref rows to the staged
          // object while THIS attempt is still pending and owned by this
          // user. The stuck-attempt settlement pass flips >6h pending rows
          // to aborted under the SAME user advisory lock withStorageQuota
          // holds here, so a pending->committed update that matches a row is
          // proof the settlement pass did not win; if it did win, the orphan
          // reconciler may already have deleted the staged object and this
          // transaction MUST NOT commit rows referencing it. Age is not
          // ownership - the CAS is.
          const admission = await tx
            .update(studioVedFontAcquireAttempts)
            .set({ status: "committed", settledAt: new Date() })
            .where(
              and(
                eq(studioVedFontAcquireAttempts.attemptId, attemptId),
                eq(studioVedFontAcquireAttempts.userId, user.id),
                eq(studioVedFontAcquireAttempts.status, "pending"),
              ),
            )
            .returning({ attemptId: studioVedFontAcquireAttempts.attemptId });
          if (admission.length === 0) {
            throw new StudioError(
              409,
              "font_acquire_attempt_settled",
              "フォント取得の試行が既に終結しているため、保存をやり直してください。",
            );
          }

          const lockedGraph = await lockWorkflowForOutput(tx, workflowId); // serialize with save/copy/delete on the locked graph
          // Node identity from the LOCKED graph (HIS v15: acquisition had no
          // node existence gate): the target must be a live video_edit node.
          const lockedNode = (lockedGraph?.nodes ?? []).find((n) => n.id === nodeId);
          if (!lockedNode || (lockedNode.data as { kind?: string } | undefined)?.kind !== "video_edit") {
            throw new StudioError(404, "not_found", "video_edit ノードが見つかりません。");
          }

          const existing = (
            await tx
              .select()
              .from(studioVedFontContents)
              .where(and(eq(studioVedFontContents.userId, user.id), eq(studioVedFontContents.sha256, sha256)))
              .limit(1)
          )[0];
          let cid: string;
          let fresh = false;
          // Notice authority on dedup (LIC integration + HIS v20 integrated
          // findings 1-2): a row carrying a COMPLETE server-qualified artifact
          // (strict schema + content digest, isCompleteFontNoticeArtifact)
          // keeps it immutably - dedup never swaps notices across requests.
          // A legacy row (null, truncated URL, name 13/14 snippet) is MIGRATED
          // NOW under the owner locks this transaction already holds: the
          // fresh qualification above was computed from THIS fetch's bytes and
          // dedup matched the digest, so the artifact is bound to the row's
          // exact content. Nonempty is never treated as complete. The
          // response returns EXACTLY the persisted row artifact in every
          // branch - never a value the DB does not hold.
          let rowLicense: string;
          if (existing && existing.state === "active") {
            cid = existing.id; // owner-scoped dedup: reuse committed content
            if (isCompleteFontNoticeArtifact(existing.license, existing.sha256)) {
              rowLicense = existing.license as string;
            } else {
              await tx
                .update(studioVedFontContents)
                .set({ license })
                .where(and(eq(studioVedFontContents.id, existing.id), eq(studioVedFontContents.state, "active")));
              rowLicense = license;
            }
          } else if (existing) {
            // Tombstoned dedup row: revive under the SAME locks that guard GC,
            // re-pointing at THIS attempt's already-written object. The old
            // tombstoned key is deleted post-commit (best-effort; the orphan
            // reconciler is the durable backstop). A complete immutable
            // artifact is preserved; a legacy/null one is migrated to the
            // fresh qualification of the row's exact (digest-matched) bytes.
            const persistedLicense = isCompleteFontNoticeArtifact(existing.license, existing.sha256)
              ? (existing.license as string)
              : license;
            supersededKey = existing.objectKey;
            await tx
              .update(studioVedFontContents)
              .set({
                state: "active",
                objectKey,
                sizeBytes: bytes.length,
                expandedBytes,
                sourceUrl,
                license: persistedLicense,
              })
              .where(and(eq(studioVedFontContents.id, existing.id), eq(studioVedFontContents.state, "tombstoned")));
            cid = existing.id;
            rowLicense = persistedLicense;
            fresh = true;
          } else {
            const rows = await tx
              .insert(studioVedFontContents)
              .values({
                userId: user.id,
                sha256,
                sizeBytes: bytes.length,
                expandedBytes,
                container: "woff2",
                objectKey,
                sourceUrl,
                license,
                state: "active",
              })
              .returning({ id: studioVedFontContents.id });
            cid = rows[0].id as string;
            rowLicense = license;
            fresh = true;
          }

          // Declaration ref INSIDE the same transaction (HIS v15 blocker: a
          // ref outside the fence let deletion tombstone content between
          // dedup and ref insert).
          await tx
            .insert(studioVedFontRefs)
            .values({
              contentId: cid,
              userId: user.id,
              workflowId,
              nodeId,
              family: sel.family,
              weight: sel.weight,
              style: sel.style,
              subset: block.subset,
              unicodeRange: block.unicodeRange || null,
            })
            .onConflictDoNothing();
          // The attempt was already settled COMMITTED at admission above, in
          // the same transaction as the content row/ref that owns its
          // outcome - an ambiguous transport failure leaves BOTH committed
          // or BOTH rolled back.
          return { cid, fresh, rowLicense };
        },
        {
          beforeUserLock: async (tx: any) => {
            await fenceVedAccountMutation(tx, user.id);
          },
        },
      );
      contentId = committed.cid;
      assetLicense = committed.rowLicense;
      if (!committed.fresh) {
        // Dedup winner reuse: this attempt's object is unreferenced - safe
        // to delete (it is attempt-owned, never shared).
        try {
          await deleteObject(objectKey);
        } catch {
          /* orphan: reconciler sweep */
        }
      }
    } catch (e) {
      // Ambiguous commit (HIS v16 group 3): the transaction MAY have
      // committed - including the attempt's own COMMITTED mark - before the
      // transport failed. Marking aborted is therefore conditional: only a
      // still-pending row is flipped, so a committed attempt is never
      // reverted, and NOTHING is deleted here. The fenced reconciler owns
      // the object once the attempt is durably settled.
      try {
        await db
          .update(studioVedFontAcquireAttempts)
          .set({ status: "aborted", settledAt: new Date() })
          .where(
            and(
              eq(studioVedFontAcquireAttempts.attemptId, attemptId),
              eq(studioVedFontAcquireAttempts.status, "pending"),
            ),
          );
      } catch {
        /* attempt row stays pending: reconciler never touches the key */
      }

      throw e;
    }

    // Revival superseded an older tombstoned object: delete it best-effort
    // AFTER commit; the reconciler sweep is the durable backstop.
    if (supersededKey && supersededKey !== objectKey) {
      try {
        await deleteObject(supersededKey);
      } catch {
        /* orphan: reconciler sweep */
      }
    }

    assets.push({
      contentId,
      sha256,
      url: `/api/studio/ved-fonts/${contentId}/bytes`,
      subset: block.subset,
      unicodeRange: block.unicodeRange || null,
      sizeBytes: bytes.length,
      expandedBytes,
      // Notice artifact (LIC integration): the content row's FULL readable
      // notice (binary rights + complete upstream documents, digest-bound)
      // travels WITH the declaration, so copies, publications and render
      // snapshots carry the actual applicable terms, not a classification.
      license: assetLicense,
      noticeUrl: `/api/studio/ved-fonts/${contentId}/notices`,
    });
  }

  return {
    family: sel.family,
    weight: sel.weight,
    style: sel.style,
    assets,
  };
}

// List declarations for one editor node (UI resolves owned bytes from these).
export async function listVedFonts(user: SessionUser, deps: StudioAppDeps, workflowId: string, nodeId: string) {
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await accessFor(user, workflow, deps.billing);
  if (!canView(access) && workflow.ownerId !== user.id && !isAdminUser(user)) throw accessError(access);
  const refs = await db
    .select({
      id: studioVedFontRefs.id,
      contentId: studioVedFontRefs.contentId,
      family: studioVedFontRefs.family,
      weight: studioVedFontRefs.weight,
      style: studioVedFontRefs.style,
      subset: studioVedFontRefs.subset,
      unicodeRange: studioVedFontRefs.unicodeRange,
      sha256: studioVedFontContents.sha256,
      sizeBytes: studioVedFontContents.sizeBytes,
      state: studioVedFontContents.state,
      license: studioVedFontContents.license,
    })
    .from(studioVedFontRefs)
    .innerJoin(studioVedFontContents, eq(studioVedFontRefs.contentId, studioVedFontContents.id))
    .where(and(eq(studioVedFontRefs.workflowId, workflowId), eq(studioVedFontRefs.nodeId, nodeId)));
  return refs
    .filter((r) => r.state === "active")
    .map((r) => ({
      refId: r.id,
      contentId: r.contentId,
      family: r.family,
      weight: r.weight,
      style: r.style,
      subset: r.subset,
      unicodeRange: r.unicodeRange,
      sha256: r.sha256,
      sizeBytes: r.sizeBytes,
      bytesUrl: `/api/studio/ved-fonts/${r.contentId}/bytes`,
      noticeUrl: `/api/studio/ved-fonts/${r.contentId}/notices`,
      license: r.license, // full notice artifact accompanies the binary reference
    }));
}

// List the font declarations of a PUBLISHED listing (HIS v15): buyers read
// the immutable publication snapshot's fonts, never the seller's live rows.
// Every contentId the snapshot names must still be pinned + active; a
// seller-side GC cannot reclaim pinned content, so a live listing's fonts
// always resolve.
export async function listVedPublicationFonts(user: SessionUser, deps: StudioAppDeps, publicationId: string) {
  await requireNotSuspended(user.id);
  // Visibility is evaluated at READ time against the CURRENT state (HIS v16
  // closeout): publication rows and their pins persist after the workflow is
  // made private, superseded, or suspended, so a pin or publication row
  // alone never implies disclosure. The publication must be the workflow's
  // CURRENT listing, the workflow public AND active - the same gate the
  // house applies to the public workflow view (workflows.ts:825).
  const pub = (
    await db
      .select({
        id: studioMarketplacePublications.id,
        videoEdits: studioMarketplacePublications.videoEdits,
        visibility: studioWorkflows.visibility,
        status: studioWorkflows.status,
        currentListingId: studioWorkflows.marketplaceListingId,
      })
      .from(studioMarketplacePublications)
      .innerJoin(studioWorkflows, eq(studioMarketplacePublications.workflowId, studioWorkflows.id))
      .where(eq(studioMarketplacePublications.id, publicationId))
      .limit(1)
  )[0];
  if (!pub || pub.visibility !== "public" || pub.status !== "active" || pub.currentListingId !== pub.id) {
    throw new StudioError(404, "not_found", "公開が見つかりません。");
  }

  const contentIds = new Set<string>();
  type PubDoc = { document?: { fonts?: Array<{ assets?: Array<{ contentId?: string }> }> } };
  for (const d of (pub.videoEdits as PubDoc[] | null) ?? []) {
    for (const f of d?.document?.fonts ?? [])
      for (const a of f?.assets ?? []) if (a?.contentId) contentIds.add(a.contentId);
  }

  if (contentIds.size === 0) return [];
  const rows = await db
    .select({
      contentId: studioVedFontPublicationPins.contentId,
      sha256: studioVedFontContents.sha256,
      sizeBytes: studioVedFontContents.sizeBytes,
      expandedBytes: studioVedFontContents.expandedBytes,
      state: studioVedFontContents.state,
      license: studioVedFontContents.license,
    })
    .from(studioVedFontPublicationPins)
    .innerJoin(studioVedFontContents, eq(studioVedFontPublicationPins.contentId, studioVedFontContents.id))
    .where(
      and(
        eq(studioVedFontPublicationPins.publicationId, pub.id),
        inArray(studioVedFontPublicationPins.contentId, [...contentIds]),
      ),
    );
  return rows
    .filter((r) => r.state === "active")
    .map((r) => ({
      contentId: r.contentId,
      sha256: r.sha256,
      sizeBytes: r.sizeBytes,
      expandedBytes: r.expandedBytes,
      bytesUrl: `/api/studio/ved-fonts/${r.contentId}/bytes`,
      noticeUrl: `/api/studio/ved-fonts/${r.contentId}/notices`,
      license: r.license, // buyers receive the applicable terms with the font
    }));
}

// ---------------------------------------------------------------------------
// GET bytes: owner-only proxy stream (the bucket sends no CORS headers, so
// the UI's FontFace fetch must come through the API, mirroring the media
// proxy route). Content is immutable; identity is the row, never a client id.
// ---------------------------------------------------------------------------
// Shared content authorization (LIC delivery): the bytes route AND the
// notices route run THE SAME owner-or-entitled-publication check so the
// two paths can never drift apart.
async function requireVedFontContentAccess(user: SessionUser, contentId: string) {
  await requireNotSuspended(user.id);
  const row = (
    await db.select().from(studioVedFontContents).where(eq(studioVedFontContents.id, contentId)).limit(1)
  )[0];
  if (!row || row.state !== "active") throw new StudioError(404, "not_found", "フォントが見つかりません。");
  if (row.userId !== user.id && !isAdminUser(user)) {
    // Publication ACL (HIS v16 closeout): a non-owner may stream bytes ONLY
    // while this exact content is pinned by the workflow's CURRENT listing
    // AND that workflow is public AND active. Retained history pins on
    // superseded publications, and pins on workflows since made private or
    // suspended, never imply disclosure - the pin row's mere existence was
    // the v15 leak.
    const pin = (
      await db
        .select({ publicationId: studioVedFontPublicationPins.publicationId })
        .from(studioVedFontPublicationPins)
        .innerJoin(
          studioMarketplacePublications,
          eq(studioVedFontPublicationPins.publicationId, studioMarketplacePublications.id),
        )
        .innerJoin(
          studioWorkflows,
          and(
            eq(studioMarketplacePublications.workflowId, studioWorkflows.id),
            eq(studioWorkflows.visibility, "public"),
            eq(studioWorkflows.status, "active"),
          ),
        )
        .where(
          and(
            eq(studioVedFontPublicationPins.contentId, contentId),
            eq(studioWorkflows.marketplaceListingId, studioMarketplacePublications.id),
          ),
        )
        .limit(1)
    )[0];
    if (!pin) throw new StudioError(404, "not_found", "フォントが見つかりません。");
  }

  return row;
}

export async function streamVedFontBytes(user: SessionUser, contentId: string) {
  const row = await requireVedFontContentAccess(user, contentId);
  const st = studioStorage();
  if (!st) throw new StudioError(503, "storage_unavailable", "ストレージが利用できません。");
  const out = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: row.objectKey }));
  return { body: out.Body as any, contentType: "font/woff2", contentLength: row.sizeBytes, sha256: row.sha256 };
}

// GET notices (LIC delivery): the FULL immutable readable notice artifact
// for the content, under THE SAME authorization as the bytes. An entitled
// buyer receives the applicable terms with the font; nothing owner-private
// beyond public font provenance is exposed (the artifact carries only the
// family, digests, sources and license texts).
export async function streamVedFontNotices(user: SessionUser, contentId: string) {
  const row = await requireVedFontContentAccess(user, contentId);
  if (!row.license) throw new StudioError(404, "not_found", "フォントのライセンス情報が見つかりません。");
  return { text: row.license };
}

// ---------------------------------------------------------------------------
// DELETE one declaration ref, then guarded content GC. Guard (HIS: current-
// doc-only is insufficient): refuse while ANY non-terminal render job exists
// for this (workflow,node) - queued|leased|running|cancel_requested jobs pin
// every declaration they snapshotted; retained snapshots keep their refs
// until retention cleanup. Content is reclaimed only after an atomic
// no-ref check under the same per-user advisory lock serialization; object
// deletion is best-effort with a tombstoned row left for retry.
// ---------------------------------------------------------------------------
const NONTERMINAL_RENDER_STATUSES = ["queued", "leased", "running", "cancel_requested"] as const;

export async function deleteVedFontRef(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  refId: string,
) {
  await requireVedFontWriteAccess(user, workflowId);

  // ONE transaction holding the workflow's FOR UPDATE lock (the same lock
  // renderVideoEdit's enqueue tx holds), so the in-flight-job check, the ref
  // delete, and the GC decision serialize against any concurrent enqueue -
  // no window where an enqueue slips a pin in after the check.
  let reclaimed = false;
  let objectKeyToDelete: string | null = null;
  await db.transaction(async (tx) => {
    await fenceVedAccountMutation(tx, user.id);
    // Lock order user advisory -> workflow, the SAME order acquire/quota
    // uses (HIS v15: the reverse order was an inversion).
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
    await lockWorkflowForOutput(tx, workflowId);
    const ref = (await tx.select().from(studioVedFontRefs).where(eq(studioVedFontRefs.id, refId)).limit(1))[0];
    if (!ref || ref.workflowId !== workflowId || ref.nodeId !== nodeId || ref.userId !== user.id) {
      throw new StudioError(404, "not_found", "フォント宣言が見つかりません。");
    }

    // Current saved document still pinning this content -> refuse (HIS v15:
    // deleting the last loose ref must not break a saved edit). The project
    // row is read under the workflow lock above, so this is authoritative.
    const project = (
      await tx
        .select({ document: studioVideoEditProjects.document })
        .from(studioVideoEditProjects)
        .where(and(eq(studioVideoEditProjects.workflowId, workflowId), eq(studioVideoEditProjects.nodeId, nodeId)))
        .limit(1)
    )[0];
    const docFonts = (project?.document as { fonts?: Array<{ assets?: Array<{ contentId?: string }> }> })?.fonts ?? [];
    if (docFonts.some((f) => (f.assets ?? []).some((a) => a?.contentId === ref.contentId))) {
      throw new StudioError(
        409,
        "font_in_use",
        "保存済みの編集がこのフォントを使用しています。先に編集から削除してください。",
      );
    }

    const active = await tx
      .select({ id: studioVedRenderJobs.id })
      .from(studioVedRenderJobs)
      .where(
        and(
          eq(studioVedRenderJobs.workflowId, workflowId),
          eq(studioVedRenderJobs.nodeId, nodeId),
          inArray(studioVedRenderJobs.status, NONTERMINAL_RENDER_STATUSES as unknown as string[]),
        ),
      )
      .limit(1);
    if (active.length > 0) {
      throw new StudioError(
        409,
        "render_in_flight",
        "レンダリング実行中のためフォント宣言を削除できません。完了またはキャンセルを待ってください。",
      );
    }

    await tx.delete(studioVedFontRefs).where(eq(studioVedFontRefs.id, refId));

    // Guarded GC: reclaim only when NO declaration ref AND NO retained job
    // pin (retained replay history) names the content, atomically under the
    // user advisory + workflow locks already held by this transaction, so a
    // concurrent acquire cannot resurrect a reference to content being
    // reclaimed.
    const remainingRefs = await tx
      .select({ id: studioVedFontRefs.id })
      .from(studioVedFontRefs)
      .where(eq(studioVedFontRefs.contentId, ref.contentId))
      .limit(1);
    if (remainingRefs.length > 0) return;
    const remainingPins = await tx
      .select({ jobId: studioVedFontJobPins.jobId })
      .from(studioVedFontJobPins)
      .where(eq(studioVedFontJobPins.contentId, ref.contentId))
      .limit(1);
    if (remainingPins.length > 0) return;
    // Publication pin retention (HIS copy/publication ruling + v15):
    // authoritative immutable pin rows written at publish; unpublish
    // cascades them with the publication row. No substring scans.
    const remainingPubPins = await tx
      .select({ publicationId: studioVedFontPublicationPins.publicationId })
      .from(studioVedFontPublicationPins)
      .where(eq(studioVedFontPublicationPins.contentId, ref.contentId))
      .limit(1);
    if (remainingPubPins.length > 0) return;
    // History retention (issue #5): retained undo/redo records may still
    // name the font declaration; their holds forbid reclamation.
    if (await vedHistoryFontContentHeld(tx, ref.contentId)) return;
    const updated = await tx
      .update(studioVedFontContents)
      .set({ state: "tombstoned" })
      .where(and(eq(studioVedFontContents.id, ref.contentId), eq(studioVedFontContents.state, "active")))
      .returning({ objectKey: studioVedFontContents.objectKey });
    if (updated.length > 0) {
      reclaimed = true;
      objectKeyToDelete = updated[0].objectKey;
    }
  });
  // Object deletion AFTER the commit, best-effort: on failure the tombstoned
  // row (excluded from usage) + object remain for the retention/retry pass.
  if (objectKeyToDelete) {
    try {
      await deleteObject(objectKeyToDelete);
    } catch {
      /* tombstoned row + object remain for the retention/retry pass */
    }
  }

  return { deleted: true, contentReclaimed: reclaimed };
}

// Pure notice rewrite shared by save normalization and NEW-candidate
// normalization (render snapshot, copy, publication). Rows MUST already be
// validated by the caller (active / owned / digest / complete artifact).
// Returns a normalized copy; the original object is never mutated.
function rewriteFontNoticesFromRows<T extends { license: string | null }>(
  document: unknown,
  rows: Map<string, T | null>,
): unknown {
  const doc = document as {
    fonts?: Array<{
      family?: string;
      license?: string;
      assets?: Array<{ contentId?: string; sha256?: string; license?: string }>;
    }>;
  };
  const fonts = doc?.fonts ?? [];
  let changed = false;
  const normalizedFaces = fonts.map((face) => {
    const faceLicenses: string[] = [];
    const assets = (face.assets ?? []).map((asset) => {
      const cid = asset?.contentId;
      if (!cid) return asset;
      const rowLicense = rows.get(cid)!.license!;
      if (!faceLicenses.includes(rowLicense)) faceLicenses.push(rowLicense);
      if (asset.license === rowLicense) return asset;
      changed = true;
      return { ...asset, license: rowLicense };
    });
    const aggregated = faceLicenses.join("\n\n---\n\n");
    if (faceLicenses.length > 0 && face.license !== aggregated) {
      changed = true;
      return { ...face, assets, license: aggregated };
    }

    if (assets.some((a, i) => a !== (face.assets ?? [])[i])) return { ...face, assets };
    return face;
  });
  return changed ? { ...doc, fonts: normalizedFaces } : document;
}

// ---------------------------------------------------------------------------
// Save-time owned-pin resolution (HIS v15: a forged contentId/digest in a
// document must not persist). Called INSIDE the edit transaction after
// validateDocument: every owned pin must resolve to an ACTIVE row OWNED BY
// THE SAVING USER, with the row's server-computed digest equal to the pin.
// ---------------------------------------------------------------------------
export async function verifyOwnedFontPins(tx: any, userId: string, document: unknown): Promise<unknown> {
  const doc = document as {
    fonts?: Array<{
      family?: string;
      license?: string;
      assets?: Array<{ contentId?: string; sha256?: string; license?: string }>;
    }>;
  };
  const fonts = doc?.fonts ?? [];
  // Validate EVERY pin occurrence (HIS v16 group 5): one content declared
  // twice with conflicting digests must not let the second pin ride on the
  // first occurrence's check. The row read is cached per contentId; the
  // digest comparison happens for every declaration.
  const rows = new Map<string, { userId: string; sha256: string; state: string; license: string | null } | null>();
  for (const face of fonts) {
    for (const asset of face.assets ?? []) {
      const cid = asset?.contentId;
      if (!cid) continue;
      if (!rows.has(cid)) {
        rows.set(
          cid,
          (
            await tx
              .select({
                userId: studioVedFontContents.userId,
                sha256: studioVedFontContents.sha256,
                state: studioVedFontContents.state,
                license: studioVedFontContents.license,
              })
              .from(studioVedFontContents)
              .where(eq(studioVedFontContents.id, cid))
              .for("share")
              .limit(1)
          )[0] ?? null,
        );
      }

      const row = rows.get(cid);
      if (!row || row.state !== "active" || row.userId !== userId || row.sha256 !== asset.sha256) {
        throw new StudioError(400, "font_pin_invalid", "フォント宣言が所有コンテンツと一致しません。");
      }

      // A pinned row without a COMPLETE server-qualified notice artifact
      // cannot back a saved declaration (LIC integration + HIS v20 finding
      // 1): a legacy nonempty string is refused exactly like a null one.
      // Re-acquire migrates the row under owner locks (acquire dedup), and
      // the editor's open-time migration re-acquires these faces.
      if (!isCompleteFontNoticeArtifact(row.license, row.sha256)) {
        throw new StudioError(
          409,
          "font_reacquire_required",
          "フォントのライセンス情報が不完全です。エディターで開き直すと自動で移行されます。",
        );
      }
    }
  }

  // AUTHORITATIVE NOTICE NORMALIZATION (LIC integration): the persisted
  // document's notice fields are REWRITTEN from the owned content rows -
  // a client-supplied face/asset license is never trusted or persisted.
  // Returns a normalized copy; the original object is not mutated. Save,
  // replay, render-snapshot, copy and publication all inherit the
  // normalized value because every one of them derives from THIS saved
  // document.
  return rewriteFontNoticesFromRows(document, rows);
}

// ---------------------------------------------------------------------------
// NEW-candidate notice normalization (HIS v21 remaining finding): a content
// row migrated by re-acquire does NOT rewrite already-saved documents, so a
// stale candidate can carry legacy notice text past a row-only gate into a
// persisted render snapshot, copy, or publication. Every one of those
// candidates is a NEW artifact, never historical - so each boundary calls
// this to validate every named row (active, owned by the actor, digest
// match when the pin carries one, COMPLETE artifact) and rewrite the
// candidate's notices from those rows. The caller MUST size-admit the
// returned document (validateDocument) before persisting it. Immutable
// historical artifacts are never touched.
// ---------------------------------------------------------------------------
export async function normalizeCandidateFontNotices(tx: any, ownerUserId: string, document: unknown): Promise<unknown> {
  const doc = document as { fonts?: Array<{ assets?: Array<{ contentId?: string; sha256?: string }> }> };
  const fonts = doc?.fonts ?? [];
  const rows = new Map<string, { userId: string; sha256: string; state: string; license: string | null } | null>();
  for (const face of fonts) {
    for (const asset of face.assets ?? []) {
      const cid = asset?.contentId;
      if (!cid) continue;
      if (!rows.has(cid)) {
        rows.set(
          cid,
          (
            await tx
              .select({
                userId: studioVedFontContents.userId,
                sha256: studioVedFontContents.sha256,
                state: studioVedFontContents.state,
                license: studioVedFontContents.license,
              })
              .from(studioVedFontContents)
              .where(eq(studioVedFontContents.id, cid))
              .for("share")
              .limit(1)
          )[0] ?? null,
        );
      }

      const row = rows.get(cid);
      if (
        !row ||
        row.state !== "active" ||
        row.userId !== ownerUserId ||
        (asset.sha256 && row.sha256 !== asset.sha256)
      ) {
        throw new StudioError(409, "font_unavailable", "フォントが利用できません。");
      }

      if (!isCompleteFontNoticeArtifact(row.license, row.sha256)) {
        throw new StudioError(
          409,
          "font_reacquire_required",
          "フォントのライセンス情報が不完全です。エディターで開き直すと自動で移行されます。",
        );
      }
    }
  }

  return rewriteFontNoticesFromRows(document, rows);
}

// ---------------------------------------------------------------------------
// Render enqueue pin (HIS: job/snapshot leases). Called INSIDE the render
// enqueue transaction in app/video-edit.ts, after the job row is inserted:
// every content the node's declarations currently name is pinned to the job,
// so queued/running work AND the retained input snapshot keep their bytes
// until the job row's own retention purge cascades the pin.
// ---------------------------------------------------------------------------
export async function pinVedFontsForRenderJob(
  tx: any,
  jobId: string,
  ownerUserId: string,
  workflowId: string,
  nodeId: string,
  inputSnapshot: unknown,
): Promise<void> {
  // Pins come from the ACTUAL snapshot being rendered (HIS v15: not from
  // loose refs, which can drift from the saved document). Every contentId
  // the snapshotted document pins must still be an ACTIVE row owned by the
  // JOB'S OWNER (HIS v16 group 5: the ownership comparison was missing) -
  // a stale or cross-owner pin fails the enqueue truthfully. Every pin
  // occurrence is validated; the row read is cached per contentId.
  const fonts =
    (inputSnapshot as { document?: { fonts?: Array<{ assets?: Array<{ contentId?: string; sha256?: string }> }> } })
      ?.document?.fonts ?? [];
  const rows = new Map<string, { userId: string; sha256: string; state: string; license: string | null } | null>();
  const pinned = new Set<string>();
  for (const face of fonts) {
    for (const asset of face.assets ?? []) {
      const cid = asset?.contentId;
      // A legacy provider-URL declaration can never render (HIS v16 group
      // 5): refuse the ENQUEUE explicitly instead of queueing a job the
      // worker can only reject. The editor's open-time migration re-pins.
      if (!cid) {
        throw new StudioError(
          409,
          "font_reacquire_required",
          "フォントは所有コンテンツへの再取得が必要です。エディターで開き直すと自動で移行されます。",
        );
      }

      if (!rows.has(cid)) {
        rows.set(
          cid,
          (
            await tx
              .select({
                userId: studioVedFontContents.userId,
                sha256: studioVedFontContents.sha256,
                state: studioVedFontContents.state,
                license: studioVedFontContents.license,
              })
              .from(studioVedFontContents)
              .where(eq(studioVedFontContents.id, cid))
              .for("share")
              .limit(1)
          )[0] ?? null,
        );
      }

      const row = rows.get(cid);
      if (
        !row ||
        row.state !== "active" ||
        row.userId !== ownerUserId ||
        (asset.sha256 && row.sha256 !== asset.sha256)
      ) {
        throw new StudioError(409, "font_unavailable", "スナップショットのフォントが利用できません。");
      }

      // Same complete-artifact gate as save (HIS v20 finding 4): a legacy
      // row must be migrated by re-acquire before it can back a render job.
      if (!isCompleteFontNoticeArtifact(row.license, row.sha256)) {
        throw new StudioError(
          409,
          "font_reacquire_required",
          "フォントのライセンス情報が不完全です。エディターで開き直すと自動で移行されます。",
        );
      }

      if (pinned.has(cid)) continue;
      pinned.add(cid);
      await tx.insert(studioVedFontJobPins).values({ jobId, contentId: cid }).onConflictDoNothing();
    }
  }
}

// ---------------------------------------------------------------------------
// Save-time AUTHORITATIVE ref binding (HIS v17 defect 4): the saved
// document IS the declaration of which content a node uses. Every save
// synchronizes studio_ved_font_refs to the document's declared pins, so
// ownership lifecycle never depends on which surface originally acquired
// the content: a same-owner node that saves a contentId gets a durable
// ref, and deleting ANOTHER node's ref can never tombstone bytes this
// saved document still names. Stale refs for declarations the save
// removed are pruned, and a pruned content with no remaining refs/pins is
// tombstoned under the same fencing as the delete route (the caller's
// transaction already holds hashtext(userId) via lockGraphAssetReferences
// and the workflow row lock), so unreferenced content cannot leak. The
// object itself is reclaimed by the retention sweep under
// confirmed-deletion accounting. verifyOwnedFontPins MUST run first (this
// binds only server-verified owned pins).
// ---------------------------------------------------------------------------
export async function syncSavedVedFontRefs(
  tx: any,
  userId: string,
  workflowId: string,
  nodeId: string,
  document: unknown,
): Promise<void> {
  const fonts =
    (
      document as {
        fonts?: Array<{
          family: string;
          weight: number;
          style: string;
          assets?: Array<{ contentId?: string; subset?: string; unicodeRange?: string }>;
        }>;
      }
    )?.fonts ?? [];
  const declared = new Map<
    string,
    { family: string; weight: number; style: string; subset: string; unicodeRange: string | null }
  >();
  for (const face of fonts) {
    for (const asset of face.assets ?? []) {
      const contentId = asset?.contentId;
      if (!contentId) continue; // save already refused legacy provider-URL declarations
      const subset = asset.subset || asset.unicodeRange || "full";
      const key = `${contentId}/${subset}`;
      if (declared.has(key)) continue;
      declared.set(key, {
        family: face.family,
        weight: face.weight,
        style: face.style === "italic" ? "italic" : "normal",
        subset,
        unicodeRange: asset.unicodeRange ?? null,
      });
    }
  }

  // 1. Bind every declared pin to this node (idempotent).
  for (const [key, d] of declared) {
    const contentId = key.slice(0, key.indexOf("/"));
    await tx
      .insert(studioVedFontRefs)
      .values({
        contentId,
        userId,
        workflowId,
        nodeId,
        family: d.family,
        weight: d.weight,
        style: d.style,
        subset: d.subset,
        unicodeRange: d.unicodeRange,
      })
      .onConflictDoNothing();
  }

  // 2. Prune this node's refs the saved document no longer declares.
  const declaredContentIds = new Set([...declared.keys()].map((k) => k.slice(0, k.indexOf("/"))));
  const existing = await tx
    .select({ id: studioVedFontRefs.id, contentId: studioVedFontRefs.contentId })
    .from(studioVedFontRefs)
    .where(
      and(
        eq(studioVedFontRefs.workflowId, workflowId),
        eq(studioVedFontRefs.nodeId, nodeId),
        eq(studioVedFontRefs.userId, userId),
      ),
    );
  const prunedContentIds = new Set<string>();
  for (const ref of existing) {
    if (declaredContentIds.has(ref.contentId)) continue;
    await tx.delete(studioVedFontRefs).where(eq(studioVedFontRefs.id, ref.id));
    prunedContentIds.add(ref.contentId);
  }

  // 3. Guarded GC for pruned content: the SAME rule as deleteVedFontRef -
  //    tombstone only when no declaration ref, retained job pin, or
  //    publication pin names the content anywhere. Conditional
  //    active->tombstoned so a concurrent revival/dedup wins cleanly.
  for (const contentId of prunedContentIds) {
    const remainingRefs = await tx
      .select({ id: studioVedFontRefs.id })
      .from(studioVedFontRefs)
      .where(eq(studioVedFontRefs.contentId, contentId))
      .limit(1);
    if (remainingRefs.length > 0) continue;
    const remainingPins = await tx
      .select({ jobId: studioVedFontJobPins.jobId })
      .from(studioVedFontJobPins)
      .where(eq(studioVedFontJobPins.contentId, contentId))
      .limit(1);
    if (remainingPins.length > 0) continue;
    const remainingPubPins = await tx
      .select({ publicationId: studioVedFontPublicationPins.publicationId })
      .from(studioVedFontPublicationPins)
      .where(eq(studioVedFontPublicationPins.contentId, contentId))
      .limit(1);
    if (remainingPubPins.length > 0) continue;
    // History retention (issue #5): retained undo/redo records may still
    // name the font declaration; their holds forbid reclamation.
    if (await vedHistoryFontContentHeld(tx, contentId)) continue;
    await tx
      .update(studioVedFontContents)
      .set({ state: "tombstoned" })
      .where(and(eq(studioVedFontContents.id, contentId), eq(studioVedFontContents.state, "active")));
  }
}

// ---------------------------------------------------------------------------
// Copy binding (HIS: copies need explicit readable content references or
// owned copies under their established ACL/ownership model; a known digest
// never grants another user access). Called INSIDE the copy transaction from
// app/video-edit.ts's clone functions, per copied node, AFTER the copied
// document passed validateDocument. The document's own font pins are the
// source of truth. Same-owner copy: new refs name the SAME content (shared
// content is never cascade-deleted with either workflow). Cross-owner copy
// (marketplace): FAIL CLOSED - silently keeping the source owner's contentId
// would be a cross-user grant, and server-side re-acquisition inside the
// copy transaction is out of scope; reported to HIS as the one explicit gap.
// ---------------------------------------------------------------------------
export async function bindCopiedVedFontRefs(
  tx: any,
  copier: SessionUser,
  targetWorkflowId: string,
  nodeId: string,
  document: unknown,
): Promise<void> {
  const fonts =
    (
      document as {
        fonts?: Array<{
          family: string;
          weight: number;
          style: string;
          assets?: Array<{ contentId?: string; sha256?: string; subset?: string; unicodeRange?: string }>;
        }>;
      }
    )?.fonts ?? [];
  const seen = new Set<string>();
  for (const face of fonts) {
    for (const asset of face.assets ?? []) {
      const contentId = asset?.contentId;
      if (!contentId) continue; // pre-arch-B pin (provider URL only): no owned content to bind
      const subset = asset.subset || asset.unicodeRange || "full";
      const key = `${contentId}/${subset}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const row = (
        await tx
          .select({
            userId: studioVedFontContents.userId,
            sha256: studioVedFontContents.sha256,
            state: studioVedFontContents.state,
            license: studioVedFontContents.license,
          })
          .from(studioVedFontContents)
          .where(eq(studioVedFontContents.id, contentId))
          .limit(1)
      )[0];
      if (!row || row.state !== "active") {
        throw new StudioError(409, "font_unavailable", "コピー元のフォントが利用できません。");
      }

      if (row.userId !== copier.id) {
        // Never let a copied document name another user's owned content.
        throw new StudioError(
          409,
          "font_reacquire_required",
          "このフォントはコピー元ユーザー所有のため、コピー後に再取得が必要です。",
        );
      }

      if (asset.sha256 && row.sha256 !== asset.sha256) {
        throw new StudioError(409, "font_pin_mismatch", "フォントのピンと所有コンテンツが一致しません。");
      }

      // Same complete-artifact gate as save (HIS v20 finding 4): refuse a
      // legacy/incomplete row truthfully instead of copying a declaration
      // that save/render would later reject; re-acquire migrates the row.
      if (!isCompleteFontNoticeArtifact(row.license, row.sha256)) {
        throw new StudioError(
          409,
          "font_reacquire_required",
          "フォントのライセンス情報が不完全です。エディターで開き直すと自動で移行されます。",
        );
      }

      await tx
        .insert(studioVedFontRefs)
        .values({
          contentId,
          userId: copier.id,
          workflowId: targetWorkflowId,
          nodeId,
          family: face.family,
          weight: face.weight,
          style: face.style === "italic" ? "italic" : "normal",
          subset,
          unicodeRange: asset.unicodeRange ?? null,
        })
        .onConflictDoNothing();
    }
  }
}
