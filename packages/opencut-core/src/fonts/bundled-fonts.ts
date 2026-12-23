/* Deterministic font readiness (HIS v10 point 2, v11 area 5, v12 area 3):
 * measurement and rendering must use REAL loaded faces, never silent
 * fallback metrics, on every surface - while preserving the fork's font
 * feature scope (the picker/catalog still offers arbitrary families).
 *
 * Three verifiable sources, in order:
 *  1. BUNDLED faces (metric-exact everywhere): "Arial" is shadowed by
 *     Liberation Sans, "VedBundledCJK" carries Noto Sans JP and is appended
 *     to every text stack. Loaded through FontFace.load() and confirmed via
 *     the face's own loaded promise - never document.fonts.check (v11 area
 *     5: check() can pass on fallback).
 *  2. WEBFONTS (UI surfaces only): arbitrary families load through the
 *     Google Fonts CSS path, then must appear in the FontFaceSet with
 *     status "loaded" - an actual registered face, not a matched fallback.
 *     The contained render worker blocks network fonts and fails closed.
 *  3. PLATFORM fonts: the worker image installs a FIXED font set
 *     (Dockerfile), so a metric probe that resolves a face distinct from
 *     the generic fallback proves the declared family matched there.
 *
 * Any family that cannot be verified through one of these throws - render
 * jobs and layout passes fail closed; they never measure with a fallback. */

export const BUNDLED_FONT_BASE_PATH = "/fonts/bundled";

const BUNDLED_FACES: Array<{
  family: string;
  file: string;
  weight: number;
  style: "normal" | "italic";
}> = [
  { family: "Arial", file: "LiberationSans-Regular.ttf", weight: 400, style: "normal" },
  { family: "Arial", file: "LiberationSans-Bold.ttf", weight: 700, style: "normal" },
  { family: "Arial", file: "LiberationSans-Italic.ttf", weight: 400, style: "italic" },
  { family: "Arial", file: "LiberationSans-BoldItalic.ttf", weight: 700, style: "italic" },
  { family: "VedBundledCJK", file: "NotoSansJP-Regular.otf", weight: 400, style: "normal" },
  { family: "VedBundledCJK", file: "NotoSansJP-Bold.otf", weight: 700, style: "normal" },
];

const GENERIC_FAMILIES = new Set([
  "monospace",
  "sans-serif",
  "serif",
  "system-ui",
  "cursive",
  "fantasy",
  "emoji",
  "math",
]);

const loadedFaces = new Map<string, Promise<FontFace>>();
const bundledLoadedKeys = new Set<string>();
const systemProbeCache = new Map<string, boolean>();
let basePath = BUNDLED_FONT_BASE_PATH;
let networkFontsAllowed = true;
let probeCtx: CanvasRenderingContext2D | null = null;

/** The render bundle serves fonts relative to the page; the web app serves
 *  them at /fonts/bundled. The worker calls this with its loopback base. */
export function setBundledFontBasePath(path: string): void {
  const next = path.replace(/\/$/, "");
  if (next !== basePath) {
    basePath = next;
    loadedFaces.clear();
    bundledLoadedKeys.clear();
  }
}

/** Headless render pages call this: the network-contained worker never
 *  fetches webfonts through the GENERIC path. Fonts the document DECLARES
 *  (durable identity + exact asset URL, see DeclaredFontFace) still load -
 *  that is the parity contract, not an open network door. */
export function setFontNetworkAllowed({ allowed }: { allowed: boolean }): void {
  networkFontsAllowed = allowed;
}

const weightClass = (weight: number): number => (weight >= 600 ? 700 : 400);

/** One exact font binary: the precise file URL, the SHA-256 of its bytes,
 *  and the unicode-range it covers. The DIGEST is the durable identity
 *  (HIS v13 area 1): a css2 stylesheet URL is mutable and resolves
 *  per-UA, so the document carries the resolved file URLs and every
 *  surface verifies the bytes before measuring or rendering. */
export interface DeclaredFontAsset {
  url: string;
  sha256: string;
  unicodeRange?: string;
  /** CSS2 subset id this asset's bytes cover (owned-acquisition pin). */
  subset?: string;
  /** Owned-storage identity (HIS arch B): when the bytes were acquired by
   *  the server into the user's owned font contents, this is the content
   *  row id. The worker bridge resolves it to the owned object and never
   *  fetches the provider URL; the UI uses `url` (the owned bytes route).
   *  Absent only for the detached consumers preview, which has no server. */
  contentId?: string;
}

/** Durable font identity carried in the VED document: a family/weight/style
 *  plus the EXACT font files (one per subset) the UI loaded, each pinned by
 *  digest. UI, closed editor and headless render all register precisely
 *  these verified bytes, so a family the UI applied always renders with the
 *  same real face on every surface (HIS font parity ruling). */
export interface DeclaredFontFace {
  family: string;
  weight: number;
  style: "normal" | "italic";
  assets: DeclaredFontAsset[];
  /** Notice artifact (HIS license acceptance): the verbatim rights text
   *  (name-table 13/14) the server verified and persisted with the owned
   *  content. Carried in the document so copies, publications and render
   *  snapshots keep the applicable terms next to the pinned bytes. */
  license?: string;
}

// Session-scoped (HIS v13 area 1): the declaration map belongs to ONE
// editor/render session. A session clears it at setup and teardown so a
// session never declares (or persists) faces another session loaded.
const declaredFaces = new Map<string, DeclaredFontFace>();
// The actual FontFace OBJECTS this session registered for declared faces
// (HIS v15: clearing metadata alone left registered faces behind, so a later
// session could match a stale registration). Teardown unregisters them from
// the document's FontFaceSet.
const declaredFontFaceObjects = new Map<string, FontFace[]>();
// Verified digest signature per key: registration may be skipped ONLY when
// the session already verified THESE EXACT digests (never on a family/weight
// match alone - a stale face with different bytes must re-verify).
const declaredVerifiedSig = new Map<string, string>();

/** Reset the session's declared-face registry AND unregister the FontFace
 *  objects it added. Called by the editor shell at session setup and
 *  teardown and by the headless page at load. */
export function clearDeclaredFontFaces(): void {
  declaredFaces.clear();
  declaredVerifiedSig.clear();
  if (typeof document !== "undefined") {
    for (const faces of declaredFontFaceObjects.values()) {
      for (const face of faces) {
        try {
          document.fonts.delete(face);
        } catch {
          /* already gone */
        }
      }
    }
  }

  declaredFontFaceObjects.clear();
}

const declaredKey = (f: { family: string; weight: number; style: string }): string =>
  `${f.family}:${f.weight}:${f.style}`;

export function getDeclaredFontFaces(): DeclaredFontFace[] {
  return [...declaredFaces.values()];
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The css2 RESOLUTION URL for one face - an input to resolving the exact
 *  subset files, never the durable identity itself. */
export function fontFaceStylesheetUrl({
  family,
  weight,
  style,
}: {
  family: string;
  weight: number;
  style: "normal" | "italic";
}): string {
  const axis = style === "italic" ? `ital,wght@1,${weight}` : `wght@${weight}`;
  return `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:${axis}&display=swap`;
}

/** Load ONE bundled face into this document. Throws unless the face itself
 *  confirms loaded - never a silent fallback. */
async function loadBundledFace(spec: (typeof BUNDLED_FACES)[number]): Promise<FontFace> {
  const key = `${spec.family}:${spec.weight}:${spec.style}`;
  let pending = loadedFaces.get(key);
  if (!pending) {
    pending = (async () => {
      const face = new FontFace(spec.family, `url("${basePath}/${spec.file}")`, {
        weight: String(spec.weight),
        style: spec.style,
      });
      await face.load(); // rejects on 404/invalid data
      await face.loaded;
      if (face.status !== "loaded") throw new Error(`bundled font not loaded: ${key}`);
      document.fonts.add(face);
      bundledLoadedKeys.add(key);
      return face;
    })();
    loadedFaces.set(key, pending);
    pending.catch(() => {
      loadedFaces.delete(key);
      bundledLoadedKeys.delete(key);
    });
  }

  return pending;
}

/** All six bundled faces (both families, all weights/styles). Session and
 *  render start load these so every later sync path has them. */
export async function ensureAllBundledFontsReady(): Promise<void> {
  await Promise.all(BUNDLED_FACES.map(loadBundledFace));
}

export function areBundledFontsReady(): boolean {
  return bundledLoadedKeys.size === BUNDLED_FACES.length;
}

/** Sync proof that a REAL face for the family is registered and loaded:
 *  a FontFaceSet entry with status "loaded". Stronger than
 *  document.fonts.check, which can pass through fallback matching. */
export function isFontFaceLoaded({
  family,
  weight = 400,
  style = "normal",
  exactWeight = false,
}: {
  family: string;
  weight?: number;
  style?: "normal" | "italic";
  exactWeight?: boolean;
}): boolean {
  if (typeof document === "undefined") return false;
  // Bundled faces exist only at 400/700, so their matching coerces; a
  // DECLARED weight (300, 500, 650, ...) must match exactly (HIS v15).
  const wc = exactWeight ? weight : weightClass(weight);
  for (const face of document.fonts as unknown as Iterable<FontFace>) {
    if (face.status !== "loaded") continue;
    if (face.family.replace(/"/g, "") !== family.replace(/"/g, "")) continue;
    if (face.style !== style) continue;
    const fw = face.weight.trim();
    if (fw.includes(" ")) {
      const [lo, hi] = fw.split(/\s+/).map(Number);
      if (wc < lo || wc > hi) continue;
    } else if (Number(fw) !== wc) continue;

    return true;
  }

  return false;
}

/** TRUE when this session holds face-level evidence for the family: the
 *  bundled catalog lists it, a bundled face is loaded, or a declared
 *  acquisition registered one. For such a family an EXACT weight/style
 *  requirement is decidable from verified faces, and the family-only
 *  platform probe must not override that evidence (HIS v18 finding C). */
function familyHasKnownFaces(family: string): boolean {
  if (BUNDLED_FACES.some((f) => f.family === family)) return true;
  const prefix = `${family}:`;
  for (const key of bundledLoadedKeys) if (key.startsWith(prefix)) return true;
  for (const key of declaredFaces.keys()) if (key.startsWith(prefix)) return true;
  return false;
}

/** Metric probe for platform fonts: draws a probe string with the family
 *  falling back to monospace and compares against plain monospace. The
 *  worker image's font set is fixed by the Dockerfile, so a distinct match
 *  there proves the declared family resolved. */
export function isSystemFamilyAvailable(family: string): boolean {
  if (GENERIC_FAMILIES.has(family)) return true;
  if (typeof document === "undefined") return false;
  const cached = systemProbeCache.get(family);
  if (cached !== undefined) return cached;
  probeCtx ??= document.createElement("canvas").getContext("2d");
  if (!probeCtx) return false;
  const probe = "mmmmmmmmmmlli 日本語\uD83D\uDE00";
  probeCtx.font = "16px monospace";
  const baseline = probeCtx.measureText(probe).width;
  probeCtx.font = `16px "${family.replace(/"/g, '\\"')}", monospace`;
  const matched = Math.abs(probeCtx.measureText(probe).width - baseline) > 0.5;
  systemProbeCache.set(family, matched);
  return matched;
}

/** Parse the subset @font-face blocks for one face out of a css2
 *  stylesheet body. Each subset carries its own file URL + unicode-range;
 *  ALL of them together are the face. */
function parseCss2SubsetAssets(
  css: string,
  { family, weight, style }: { family: string; weight: number; style: "normal" | "italic" },
): Array<{ url: string; unicodeRange?: string }> {
  const out: Array<{ url: string; unicodeRange?: string }> = [];
  const blockRe = /@font-face\s*{([^}]*)}/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(css)) !== null) {
    const block = match[1];
    const fam = /font-family:\s*['"]([^'"]+)['"]/.exec(block)?.[1];
    const w = /font-weight:\s*(\d+)/.exec(block)?.[1];
    const st = /font-style:\s*(\w+)/.exec(block)?.[1];
    const src = /src:\s*url\(([^)\s]+)\)/.exec(block)?.[1]?.replace(/['"]/g, "");
    const unicodeRange = /unicode-range:\s*([^;]+);/.exec(block)?.[1]?.trim();
    if (!fam || !src) continue;
    if (fam !== family) continue;
    if (Number(w) !== weight) continue;
    if ((st ?? "normal") !== style) continue;
    out.push({ url: src, ...(unicodeRange ? { unicodeRange } : {}) });
  }

  return out;
}

/** Register one exact subset binary: hash it, construct the FontFace from
 *  THE HASHED BYTES (so the registered face is provably the pinned asset),
 *  and verify the FontFaceSet. */
async function registerFontAsset({
  family,
  weight,
  style,
  bytes,
  unicodeRange,
  declaredKey: trackKey,
}: {
  family: string;
  weight: number;
  style: "normal" | "italic";
  bytes: ArrayBuffer;
  unicodeRange?: string;
  declaredKey?: string; // when set, the FontFace object is session-tracked
}): Promise<void> {
  const face = new FontFace(family, bytes, {
    weight: String(weight),
    style,
    ...(unicodeRange ? { unicodeRange } : {}),
  });
  await face.load();
  if (face.status !== "loaded") {
    throw new Error(`font asset failed to load: ${style} ${weight} "${family}"`);
  }

  document.fonts.add(face);
  if (trackKey) {
    const list = declaredFontFaceObjects.get(trackKey) ?? [];
    list.push(face);
    declaredFontFaceObjects.set(trackKey, list);
  }
}

/** Google Fonts load with durable identity (UI surfaces only): resolve the
 *  css2 stylesheet to its exact subset files, fetch + hash each one, and
 *  register the hashed bytes. Returns the declared face to persist - the
 *  same bytes every other surface will verify and register. Throws when
 *  the face cannot be resolved or verified; callers fail closed. */
async function loadNetworkFontDeclared({
  family,
  weight,
  style,
}: {
  family: string;
  weight: number;
  style: "normal" | "italic";
}): Promise<DeclaredFontFace> {
  const cssUrl = fontFaceStylesheetUrl({ family, weight, style });
  const cssResponse = await fetch(cssUrl);
  if (!cssResponse.ok) throw new Error(`font stylesheet fetch failed (${cssResponse.status})`);
  const subsets = parseCss2SubsetAssets(await cssResponse.text(), { family, weight, style });
  if (subsets.length === 0) {
    throw new Error(`no @font-face for ${style} ${weight} "${family}"`);
  }

  const assets: DeclaredFontAsset[] = [];
  for (const subset of subsets) {
    const fileResponse = await fetch(subset.url);
    if (!fileResponse.ok) throw new Error(`font file fetch failed (${fileResponse.status})`);
    const bytes = await fileResponse.arrayBuffer();
    const sha256 = await sha256Hex(bytes);
    await registerFontAsset({
      family,
      weight,
      style,
      bytes,
      ...(subset.unicodeRange ? { unicodeRange: subset.unicodeRange } : {}),
    });
    assets.push({
      url: subset.url,
      sha256,
      ...(subset.unicodeRange ? { unicodeRange: subset.unicodeRange } : {}),
    });
  }

  if (!isFontFaceLoaded({ family, weight, style })) {
    throw new Error(`loaded font face failed verification: ${style} ${weight} "${family}"`);
  }

  return { family, weight, style, assets };
}

/** Server-owned acquisition hook (HIS arch B, checkpoint5 resolution): when
 *  the VED editor host sets this, a family that needs network acquisition is
 *  resolved through the SERVER's bounded acquisition route, which persists
 *  immutable validated bytes as owned content and returns the declaration
 *  pinned by contentId + digest. The UI then registers THE OWNED bytes via
 *  the digest-verified ensureDeclaredFontsReady path - never a parallel
 *  independent provider fetch. Session-scoped; cleared at session teardown. */
export interface DeclaredFontAcquisition {
  acquire: (sel: { family: string; weight: number; style: "normal" | "italic" }) => Promise<DeclaredFontFace>;
  /** Per-surface fetch URL generation (HIS v16 group 1): the document
   *  persists the server's RELATIVE owned-route path; each surface resolves
   *  it against its own deployment base. Never persisted, so the document
   *  identity is environment-independent. */
  assetUrlFor?: (url: string) => string;
}

let declaredFontAcquisition: DeclaredFontAcquisition | null = null;

export function setDeclaredFontAcquisition(hook: DeclaredFontAcquisition | null): void {
  declaredFontAcquisition = hook;
}

/** Where a declared asset's bytes come from. Omit to fetch the declared
 *  URL directly (UI session); the worker's render page passes the loopback
 *  font bridge so the page never leaves network containment. */
export interface DeclaredFontSource {
  assetUrlFor?: (faceIndex: number, assetIndex: number, face: DeclaredFontFace) => string;
  headers?: () => Record<string, string>;
}

/** Load EXACTLY the declared faces (durable render access): every asset is
 *  fetched, its digest verified against the document's pin, and THE
 *  VERIFIED BYTES are registered as the FontFace - on any surface. NOT
 *  gated by networkFontsAllowed: identity comes from the durable document.
 *  An undeclared family never reaches here; a declared asset whose bytes
 *  fail the digest throws (fail closed, never a substituted face). */
export async function ensureDeclaredFontsReady({
  faces,
  source,
}: {
  faces: DeclaredFontFace[];
  source?: DeclaredFontSource;
}): Promise<void> {
  if (typeof document === "undefined") {
    if (faces.length > 0) throw new Error("declared fonts require a document context");
    return;
  }

  for (const [faceIndex, face] of faces.entries()) {
    // EXACT declared weight (HIS v16 group 1): weightClass coercion is a
    // bundled-catalog semantic and must never rewrite a declared weight.
    const key = declaredKey(face);
    if (!Array.isArray(face.assets) || face.assets.length === 0) {
      throw new Error(`declared font face has no pinned assets: ${face.style} ${face.weight} "${face.family}"`);
    }

    // Verified-digest skip (HIS v16 group 1): skip re-registration ONLY
    // when THIS session already verified these exact asset digests and
    // the exact-weight faces are still loaded. A same-family/weight hit
    // with unverified bytes never skips.
    const sig = face.assets
      .map((a) => (a.sha256 ?? "").toLowerCase())
      .sort()
      .join("|");
    if (
      declaredVerifiedSig.get(key) === sig &&
      isFontFaceLoaded({ family: face.family, weight: face.weight, style: face.style, exactWeight: true })
    ) {
      declaredFaces.set(key, face);
      continue;
    }

    for (const [assetIndex, asset] of face.assets.entries()) {
      const url = source?.assetUrlFor ? source.assetUrlFor(faceIndex, assetIndex, face) : asset.url;
      const response = await fetch(url, source?.headers ? { headers: source.headers() } : undefined);
      if (!response.ok) throw new Error(`declared font asset fetch failed (${response.status})`);
      const bytes = await response.arrayBuffer();
      // End-to-end digest verification on EVERY surface (HIS v13 area 1):
      // the bytes being registered are exactly the bytes the UI pinned.
      if (asset.sha256 && (await sha256Hex(bytes)) !== asset.sha256) {
        throw new Error(`declared font digest mismatch: ${face.style} ${face.weight} "${face.family}"`);
      }

      await registerFontAsset({
        family: face.family,
        weight: face.weight,
        style: face.style,
        bytes,
        ...(asset.unicodeRange ? { unicodeRange: asset.unicodeRange } : {}),
        declaredKey: key, // session-tracked: teardown unregisters THIS FontFace
      });
    }

    if (!isFontFaceLoaded({ family: face.family, weight: face.weight, style: face.style, exactWeight: true })) {
      throw new Error(`declared font face unavailable: ${face.style} ${face.weight} "${face.family}"`);
    }

    declaredFaces.set(key, face);
    declaredVerifiedSig.set(key, sig);
  }
}

/** Verify (loading if needed) ONE real face for the requirement. Throws
 *  when no source can provide it - fail closed, never fallback metrics. */
export async function ensureFontFamilyReady({
  family,
  weight,
  style,
}: {
  family: string;
  weight: number;
  style: "normal" | "italic";
}): Promise<void> {
  // EXACT-weight contract (HIS v17 defect 6): the requirement is for THIS
  // weight. The bundled catalog and the loaded-face shortcut are keyed by
  // weightClass; a coerced class must never satisfy an exact request (a
  // requested 500 must not return on a loaded/bundled 400). Only an
  // already-exact weight may use either shortcut.
  const wc = weightClass(weight);
  if (weight === wc) {
    const bundled = BUNDLED_FACES.filter(
      (face) => face.family === family && face.weight === wc && face.style === style,
    );
    if (bundled.length > 0) {
      for (const face of bundled) await loadBundledFace(face);
      return;
    }
  }

  // Exact loaded-face evidence is valid for ANY weight (HIS v19 finding 1):
  // a face this session already loaded+verified at the exact weight/style
  // satisfies the requirement regardless of the bundled 400/700 shortcut.
  // Kept OUTSIDE the weightClass guard so a loaded 500 is not thrown away
  // by the family-only gate below (async/sync gates now agree).
  if (isFontFaceLoaded({ family, weight, style, exactWeight: true })) return;
  if (GENERIC_FAMILIES.has(family)) return;
  if (networkFontsAllowed && typeof document !== "undefined") {
    // Declared faces are exact-weight (HIS v15): weightClass coercion is
    // a BUNDLED-catalog semantic only and must never rewrite a declared
    // weight (a 500 face is not a 400 face).
    if (declaredFontAcquisition) {
      // Server-owned acquisition (HIS arch B): the server persists the
      // validated bytes as owned content; we register THOSE bytes through
      // the same digest-verified path every other surface uses.
      const declared = await declaredFontAcquisition.acquire({ family, weight, style });
      const resolve = declaredFontAcquisition.assetUrlFor;
      await ensureDeclaredFontsReady({
        faces: [declared],
        ...(resolve
          ? {
              source: {
                assetUrlFor: (_fi: number, ai: number, face: DeclaredFontFace) => resolve(face.assets[ai]?.url ?? ""),
              },
            }
          : {}),
      });
      declaredFaces.set(declaredKey({ family, weight, style }), declared);
      return;
    }

    // Detached consumers preview (no server): direct provider fetch with
    // durable pinned identity, unchanged.
    const declared = await loadNetworkFontDeclared({ family, weight, style });
    declaredFaces.set(declaredKey({ family, weight, style }), declared);
    return;
  }

  // Family-only platform readiness is valid evidence ONLY for a family we
  // hold NO face-level evidence about (HIS v18 finding C): otherwise an
  // exact requirement (e.g. 500) must not be declared ready on a
  // family-only/default-weight probe when only another weight (e.g. 400)
  // is actually available. Applies in the worker too
  // (networkFontsAllowed=false reaches here).
  if (familyHasKnownFaces(family)) {
    throw new Error(`required font face unavailable: ${style} ${weight} "${family}"`);
  }

  if (isSystemFamilyAvailable(family)) return;
  throw new Error(`required font face unavailable: ${style} ${weight} "${family}"`);
}

/** Async readiness contract for measurement/render paths. The shared stack
 *  always appends VedBundledCJK, so its faces are part of every set. */
export async function ensureFontsReady({
  requirements,
}: {
  requirements: Array<{ family: string; weight: number; style: "normal" | "italic" }>;
}): Promise<void> {
  for (const face of BUNDLED_FACES.filter((f) => f.family === "VedBundledCJK")) {
    await loadBundledFace(face);
  }

  for (const req of requirements) {
    await ensureFontFamilyReady(req);
  }
}

/** SYNC readiness gate for paths that cannot await (UI subtitle import):
 *  the family must ALREADY be verified in this document; otherwise the
 *  caller persists layout.pending instead of measuring with a fallback. */
export function isFontFamilyReadySync({
  family,
  weight,
  style,
}: {
  family: string;
  weight: number;
  style: "normal" | "italic";
}): boolean {
  // Same exact-weight contract as ensureFontFamilyReady (HIS v17 defect 6):
  // a coerced weightClass must never report a coerced bundled face as ready.
  const wc = weightClass(weight);
  if (weight === wc && BUNDLED_FACES.some((f) => f.family === family && f.weight === wc && f.style === style)) {
    return bundledLoadedKeys.has(`${family}:${wc}:${style}`);
  }

  if (GENERIC_FAMILIES.has(family)) return true;
  if (isFontFaceLoaded({ family, weight, style, exactWeight: true })) return true;
  // Same exact-face contract as the async gate (HIS v18 finding C).
  if (familyHasKnownFaces(family)) return false;
  return isSystemFamilyAvailable(family);
}

/** The ONE font stack for measurement AND rendering: the requested family
 *  (preserved verbatim - no silent substitution, HIS v12 area 3), the
 *  bundled CJK fallback, then a generic. */
export function textFontStack({ fontFamily }: { fontFamily: string }): string {
  const quoted = /[^a-zA-Z0-9-]/.test(fontFamily) ? `"${fontFamily.replace(/"/g, '\\"')}"` : fontFamily;
  return `${quoted}, "VedBundledCJK", sans-serif`;
}
