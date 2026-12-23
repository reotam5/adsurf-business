/* Font loading + the glyph atlas cache. The atlas paths are unchanged fork
 * behavior; family LOADING is verified (HIS v12 area 3): arbitrary families
 * still load through the Google Fonts CSS path on UI surfaces (font feature
 * scope preserved), and every family must verify through the FontFaceSet
 * via ensureFontFamilyReady - a face that cannot be confirmed throws
 * instead of silently falling back. */
import { ensureFontFamilyReady } from "./bundled-fonts.js";
import type { FontAtlas } from "./types.js";

const FONT_ATLAS_PATH = "/fonts/font-atlas.json";
const FONT_CHUNK_PATH_PREFIX = "/fonts/font-chunk-";

let cachedAtlas: FontAtlas | null = null;
let atlasFetchPromise: Promise<FontAtlas | null> | null = null;

export function getCachedFontAtlas(): FontAtlas | null {
  return cachedAtlas;
}

export function clearFontAtlasCache(): void {
  cachedAtlas = null;
  atlasFetchPromise = null;
}

export function loadFontAtlas(): Promise<FontAtlas | null> {
  if (cachedAtlas) return Promise.resolve(cachedAtlas);
  if (atlasFetchPromise) return atlasFetchPromise;

  atlasFetchPromise = fetch(FONT_ATLAS_PATH)
    .then(async (response) => {
      if (!response.ok) return null;
      const data: FontAtlas = await response.json();
      cachedAtlas = data;
      preloadChunkImages({ atlas: data });
      return data;
    })
    .catch(() => null);

  return atlasFetchPromise;
}

function preloadChunkImages({ atlas }: { atlas: FontAtlas }): void {
  const maxChunk = Math.max(...Object.values(atlas.fonts).map((entry) => entry.ch));
  for (let i = 0; i <= maxChunk; i++) {
    // hint browser to preload chunk images without blocking
    const img = new Image();
    img.src = `${FONT_CHUNK_PATH_PREFIX}${i}.avif`;
  }
}

/** Load + VERIFY a family (both common weights). Throws when no real face
 *  can be confirmed - callers surface the failure, never measure fallback. */
export async function loadFullFont({
  family,
  weights = [400, 700],
}: {
  family: string;
  weights?: number[];
}): Promise<void> {
  for (const weight of weights) {
    await ensureFontFamilyReady({ family, weight, style: "normal" });
  }
}

export async function loadFonts({ families }: { families: string[] }): Promise<void> {
  await Promise.all(
    families.flatMap((family) => [
      ensureFontFamilyReady({ family, weight: 400, style: "normal" }),
      ensureFontFamilyReady({ family, weight: 700, style: "normal" }),
    ]),
  );
}
