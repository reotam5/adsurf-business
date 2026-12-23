// Server-only font notice qualification. No client-provided notice is authority.
// I/O and SHA-256 are injected so the host keeps its bounded fetch policy.
export type FontLicenseId = "OFL-1.1" | "Apache-2.0" | "UFL-1.0";

export type FontRightsRecord = {
  nameId: number;
  platformId: number;
  encodingId: number;
  languageId: number;
  text: string;
  rawHex?: string;
};

export type NoticeDocument = { path: string; sourceUrl: string; text: string; sha256: string };

export type FontNoticeArtifact = {
  schema: "ved-font-notices/1";
  contentSha256: string;
  family: string;
  sourceUrl: string;
  licenseId: FontLicenseId;
  upstreamRevision: string;
  upstreamDirectory: string;
  documents: NoticeDocument[];
  binaryRights: FontRightsRecord[];
  text: string;
};

export class FontNoticeError extends Error {
  readonly code = "font_notice_unresolved";
}

const MAX_TABLE = 1024 * 1024;
const MAX_DOCUMENT = 256 * 1024;
const MAX_ARTIFACT = 2 * 1024 * 1024;
const enc = new TextEncoder();

function fail(message: string): never {
  throw new FontNoticeError(message);
}

function byteLength(s: string): number {
  return enc.encode(s).byteLength;
}

/** Preserve every rights/copyright record; do not swap16() a shared view.
 * Unicode and Roman records are decoded losslessly. Legacy encodings retain
 * exact raw bytes alongside readable upstream/Unicode notices, rather than
 * silently dropping records or excluding otherwise supported fonts. */
export function extractFontRights(data: Uint8Array): FontRightsRecord[] {
  if (data.byteLength > MAX_TABLE || data.byteLength < 6) return fail("Invalid name-table size");
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = v.getUint16(2),
    offset = v.getUint16(4);
  if (v.getUint16(0) > 1 || count > 4096 || 6 + count * 12 > data.length || offset > data.length)
    return fail("Invalid name table");
  const wanted = new Set([0, 7, 8, 9, 10, 13, 14]);
  const out: FontRightsRecord[] = [];
  for (let i = 0; i < count; i++) {
    const p = 6 + i * 12;
    const platformId = v.getUint16(p),
      encodingId = v.getUint16(p + 2),
      languageId = v.getUint16(p + 4),
      nameId = v.getUint16(p + 6);
    if (!wanted.has(nameId)) continue;
    const length = v.getUint16(p + 8),
      start = offset + v.getUint16(p + 10);
    if (start + length > data.length) return fail("Invalid rights string bounds");
    const raw = data.subarray(start, start + length);
    let decoder: TextDecoder;
    if (platformId === 0 || (platformId === 3 && [0, 1, 10].includes(encodingId))) {
      if (length % 2) return fail("Odd UTF-16 rights string");
      decoder = new TextDecoder("utf-16be", { fatal: true });
    } else if (platformId === 1 && encodingId === 0) {
      decoder = new TextDecoder("macintosh", { fatal: true });
    } else {
      out.push({
        nameId,
        platformId,
        encodingId,
        languageId,
        text: "",
        rawHex: [...raw].map((b) => b.toString(16).padStart(2, "0")).join(""),
      });
      continue;
    }

    let text: string;
    try {
      text = decoder.decode(raw).replace(/\0+$/g, "");
    } catch {
      return fail("Undecodable rights string");
    }

    if (text.trim()) out.push({ nameId, platformId, encodingId, languageId, text });
  }

  return out;
}

export type FontNoticeIO = {
  // MUST read the body as a stream with refusal before retaining >maxBytes;
  // same-host HTTPS redirects only, or redirect:error. Never unrestricted fetch.
  fetchBytes: (url: string, maxBytes: number) => Promise<Uint8Array>;
  sha256: (bytes: Uint8Array) => Promise<string>;
};

type TreeEntry = { path: string; type: string; size?: number };

export type GoogleFontNoticeCatalog = {
  revision: string;
  entries: TreeEntry[];
  // Full original canonical texts distributed with the host, not URL references.
  fallbackTerms: Record<FontLicenseId, { text: string; sourceUrl: string }>;
};

const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** Sparse metadata is allowed. Only explicit recognized declarations can
 * establish a conflict here; absence/unknown references are not a denial.
 * Multiple licenses need explicit resolution rather than an invented choice. */
export function assertNoExplicitLicenseConflict(rights: FontRightsRecord[], expected: FontLicenseId): void {
  const observed = new Set<FontLicenseId>();
  for (const record of rights) {
    if (record.nameId !== 13 && record.nameId !== 14) continue;
    const text = record.text;
    if (/\b(?:sil\s+)?open\s+font\s+licen[cs]e\b/i.test(text)) observed.add("OFL-1.1");
    if (/\bapache\s+licen[cs]e\b/i.test(text)) observed.add("Apache-2.0");
    if (/\bubuntu\s+font\s+licen[cs]e\b/i.test(text)) observed.add("UFL-1.0");
    for (const [label, id, version] of [
      ["OFL", "OFL-1.1", "1.1"],
      ["Apache", "Apache-2.0", "2.0"],
      ["UFL", "UFL-1.0", "1.0"],
    ] as const) {
      for (const match of text.matchAll(new RegExp("\\b" + label + "-([0-9]+(?:\\.[0-9]+)?)\\b", "gi"))) {
        if (Number(match[1]) !== Number(version)) return fail("Explicit binary license identifier needs resolution");
        observed.add(id);
      }
    }

    // Match exact parsed host/path identities, never a domain substring or
    // attacker-controlled query containing a canonical URL's spelling.
    for (const token of text.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
      let url: URL;
      try {
        url = new URL(token.replace(/[),.;]+$/, ""));
      } catch {
        continue;
      }

      if (url.username || url.password || (url.port && url.port !== "443" && url.port !== "80")) continue;
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      const path = url.pathname.replace(/\/+$/, "").toLowerCase();
      if (
        (host === "scripts.sil.org" && path === "/ofl") ||
        (host === "openfontlicense.org" &&
          ["", "/open-font-license-official-text", "/documents/ofl.txt"].includes(path))
      )
        observed.add("OFL-1.1");
      if (host === "apache.org") {
        const apacheVersion = /^\/licenses\/license-([0-9]+(?:\.[0-9]+)?)(?:\.html|\.txt)?$/.exec(path);
        if (apacheVersion) {
          if (Number(apacheVersion[1]) !== 2)
            return fail("Explicit binary Apache license URL version needs resolution");
          observed.add("Apache-2.0");
        }
      }

      if (
        (host === "font.ubuntu.com" && ["/licence", "/licence.html"].includes(path)) ||
        (host === "ubuntu.com" && path === "/legal/font-licence")
      )
        observed.add("UFL-1.0");
    }

    // A spelled-out noncanonical version is an explicit mismatch, not sparse
    // metadata. Do not silently rewrite OFL1.0, Apache1.1 or another version.
    const versions: Array<[RegExp, string]> = [
      [/\b(?:sil\s+)?open\s+font\s+licen[cs]e\s*[,;:]?\s*(?:version|v\.?)[ \t]*([0-9]+(?:\.[0-9]+)?)/gi, "1.1"],
      [/\bapache\s+licen[cs]e\s*[,;:]?\s*(?:version|v\.?)[ \t]*([0-9]+(?:\.[0-9]+)?)/gi, "2.0"],
      [/\bubuntu\s+font\s+licen[cs]e\s*[,;:]?\s*(?:version|v\.?)[ \t]*([0-9]+(?:\.[0-9]+)?)/gi, "1.0"],
    ];
    for (const [pattern, version] of versions) {
      for (const match of text.matchAll(pattern)) {
        if (Number(match[1]) !== Number(version)) return fail("Explicit binary license version needs resolution");
      }
    }
  }

  if ([...observed].some((id) => id !== expected))
    return fail("Explicit binary and upstream family license declarations need resolution");
}

function quotedValues(text: string, key: string): string[] {
  const re = new RegExp("(?:^|\\n)\\s*" + key + ':\\s*("(?:[^"\\\\]|\\\\.)*")', "g");
  return [...text.matchAll(re)].map((m) => {
    try {
      return JSON.parse(m[1]) as string;
    } catch {
      return fail("Invalid upstream metadata string");
    }
  });
}

async function readText(io: FontNoticeIO, url: string): Promise<string> {
  const bytes = await io.fetchBytes(url, MAX_DOCUMENT);
  if (bytes.length > MAX_DOCUMENT) return fail("Notice document exceeds limit");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("Invalid UTF-8 notice document");
  }
}

function upstreamUrl(revision: string, path: string): string {
  return `https://raw.githubusercontent.com/google/fonts/${revision}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** Resolve only the actual family directory from a pinned complete tree.
 * This is family evidence, not a claim the CSS2 subset equals a repo TTF.
 * Both upstream and exact acquired binary notices are kept in the artifact. */
export async function qualifyGoogleFontNotices(input: {
  family: string;
  sourceUrl: string;
  contentSha256: string;
  rights: FontRightsRecord[];
  catalog: GoogleFontNoticeCatalog;
  io: FontNoticeIO;
}): Promise<FontNoticeArtifact> {
  const { catalog, io } = input;
  if (!/^[0-9a-f]{40}$/.test(catalog.revision) || !/^[0-9a-f]{64}$/.test(input.contentSha256))
    return fail("Unpinned notice provenance");
  const source = new URL(input.sourceUrl);
  if (
    source.protocol !== "https:" ||
    source.hostname !== "fonts.gstatic.com" ||
    source.username ||
    source.password ||
    source.port
  )
    return fail("Unexpected font source");
  const dirs = catalog.entries.filter(
    (e) => e.type === "blob" && /^(ofl|apache|ufl)\/[^/]+\/METADATA\.pb$/.test(e.path),
  );
  const candidates = dirs.filter((e) => normalized(e.path.split("/")[1]) === normalized(input.family));
  let selected: { directory: string; metadata: string } | undefined;
  for (const candidate of candidates) {
    const metadata = await readText(io, upstreamUrl(catalog.revision, candidate.path));
    const family = quotedValues(metadata, "name")[0];
    if (family === input.family) {
      if (selected) return fail("Ambiguous upstream family");
      selected = { directory: candidate.path.slice(0, -"/METADATA.pb".length), metadata };
    }
  }

  if (!selected) return fail("Family metadata needs explicit upstream resolution; no font substitution permitted");
  const license = quotedValues(selected.metadata, "license");
  const map: Record<string, FontLicenseId> = { OFL: "OFL-1.1", APACHE2: "Apache-2.0", UFL: "UFL-1.0" };
  if (license.length !== 1 || !map[license[0]]) return fail("Unsupported or ambiguous declared license");
  const licenseId = map[license[0]];
  assertNoExplicitLicenseConflict(input.rights, licenseId);
  if (
    !quotedValues(selected.metadata, "copyright").length &&
    !input.rights.some((r) => r.nameId === 0 && r.text.trim())
  )
    return fail("Missing copyright evidence");
  const documents: NoticeDocument[] = [];
  let total = byteLength(JSON.stringify(input.rights));
  const add = async (path: string, sourceUrl: string, text: string) => {
    const bytes = enc.encode(text);
    if (bytes.length > MAX_DOCUMENT || total + bytes.length > MAX_ARTIFACT)
      return fail("Complete notices exceed supported artifact size");
    total += bytes.length;
    documents.push({ path, sourceUrl, text, sha256: await io.sha256(bytes) });
  };
  await add("METADATA.pb", upstreamUrl(catalog.revision, `${selected.directory}/METADATA.pb`), selected.metadata);
  // Inventory ALL family text/markdown files, including COPYRIGHT, TRADEMARKS,
  // NOTICE, README, FONTLOG and upstream_info. Do not infer absence from a 404.
  const inventory = catalog.entries.filter(
    (e) =>
      e.type === "blob" &&
      e.path.startsWith(selected.directory + "/") &&
      e.path.slice(selected.directory.length + 1).indexOf("/") === -1 &&
      /\.(txt|md)$/i.test(e.path),
  );
  if (inventory.length > 64) return fail("Family notice inventory exceeds supported size");
  for (const entry of inventory) {
    if (entry.size !== undefined && entry.size > MAX_DOCUMENT) return fail("Upstream notice file too large");
    const url = upstreamUrl(catalog.revision, entry.path);
    await add(entry.path.slice(selected.directory.length + 1), url, await readText(io, url));
  }

  // Always include full canonical terms as well as the original family files.
  // Sparse name13/14 is classification evidence only, never the license copy.
  const fallback = catalog.fallbackTerms[licenseId];
  if (!fallback || byteLength(fallback.text) < 3500) return fail("Full canonical terms not installed");
  await add(`${licenseId}.txt`, fallback.sourceUrl, fallback.text);
  const text = [
    `Font: ${input.family}\nAcquired content SHA-256: ${input.contentSha256}\nOriginal font bytes are distributed unchanged.\nLicense: ${licenseId}\nSource: ${input.sourceUrl}\nGoogle Fonts revision: ${catalog.revision}\nDirectory: ${selected.directory}`,
    ...input.rights.map(
      (r) =>
        `Binary nameID ${r.nameId}, platform ${r.platformId}, encoding ${r.encodingId}, language ${r.languageId}:\n${r.text || `Original encoded bytes (hex): ${r.rawHex ?? ""}`}`,
    ),
    ...documents.map((d) => `===== ${d.path} =====\nSource: ${d.sourceUrl}\nSHA-256: ${d.sha256}\n\n${d.text}`),
  ].join("\n\n");
  const artifact: FontNoticeArtifact = {
    schema: "ved-font-notices/1",
    contentSha256: input.contentSha256,
    family: input.family,
    sourceUrl: input.sourceUrl,
    licenseId,
    upstreamRevision: catalog.revision,
    upstreamDirectory: selected.directory,
    documents,
    binaryRights: input.rights.map((r) => ({ ...r })),
    text,
  };
  if (byteLength(JSON.stringify(artifact)) > MAX_ARTIFACT)
    return fail("Complete serialized notice artifact exceeds limit");
  return artifact;
}

/** Called after owner/digest authorization. Return a fresh server-normalized
 * object. Ignore and replace client-supplied license/notice fields. */
export function bindAuthoritativeNotices<T extends { contentId: string; sha256: string }>(
  asset: T,
  stored: { sha256: string; artifact: FontNoticeArtifact },
): T & { license: string; notice: FontNoticeArtifact } {
  if (
    asset.sha256 !== stored.sha256 ||
    stored.artifact.contentSha256 !== stored.sha256 ||
    stored.artifact.schema !== "ved-font-notices/1"
  )
    return fail("Notice/content digest mismatch");
  const notice = JSON.parse(JSON.stringify(stored.artifact)) as FontNoticeArtifact;
  return { ...asset, license: notice.text, notice };
}
