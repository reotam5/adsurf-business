import { useEffect, useState } from "react";

// Formats whose raster still changes what the asset is. The content type comes
// from the server (/media-info: verified probe metadata + the API format table).
// "animation" = the probe verified motion (GIF, APNG, WebP); "maybe_animation" =
// GIF/WebP with no verified fact yet, so the copy stays conservative.
export type RasterMeaning = "vector" | "animation" | "maybe_animation" | "unverified";

export type RasterInfo = { meaning: RasterMeaning; format: string };

const KEY =
  /(studio-(?:uploads|publications)\/[A-Za-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9._-]*|studio\/[0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;

export function mediaKeyOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return (
      KEY.exec(
        new URL(url, window.location.origin).pathname.replace(/^\/+/, "").replace(/^api\/studio\/media\//, ""),
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

/** Server-produced still (first frame / bounded raster) of the key's asset. Nothing is stored. */
export function rasterUrlFor(url: string | null | undefined, workflowId?: string | null): string | null {
  const key = mediaKeyOf(url);
  if (!key) return null;
  const wf = workflowId ?? /^\/studio\/([0-9a-fA-F-]{36})(?:\/|$)/.exec(window.location.pathname)?.[1];
  return `/api/studio/media-raster/${key}${wf ? `?workflow=${wf}` : ""}`;
}

const cache = new Map<string, Promise<RasterInfo | null>>();

function load(url: string): Promise<RasterInfo | null> {
  const key = mediaKeyOf(url);
  if (!key) return Promise.resolve(null);
  let p = cache.get(key);
  if (!p) {
    const wf = /^\/studio\/([0-9a-fA-F-]{36})/.exec(window.location.pathname)?.[1];
    // Truth comes from the server (verified probe metadata + format table), not from the MIME type alone.
    p = fetch(`/api/studio/media-info/${key}${wf ? `?workflow=${wf}` : ""}`, { credentials: "same-origin" })
      .then(async (r) => {
        if (!r.ok) return null;
        const j = (await r.json()) as { meaning: RasterMeaning | null; format: string | null };
        return j.meaning
          ? {
              meaning: j.meaning,
              format: (j.format ?? "").toUpperCase() === "WEBP" ? "WebP" : (j.format ?? "").toUpperCase(),
            }
          : null;
      })
      .catch(() => {
        cache.delete(key);
        return null;
      });
    cache.set(key, p);
  }

  return p;
}

/** undefined = still resolving, null = ordinary image (nothing changes), else the affected format. */
export function useRasterInfo(url: string | null | undefined): RasterInfo | null | undefined {
  const [state, setState] = useState<{ url: string | null | undefined; info: RasterInfo | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void load(url).then((info) => {
      if (live) setState({ url, info });
    });
    return () => {
      live = false;
    };
  }, [url]);
  if (!url) return null;
  return state?.url === url ? state.info : undefined;
}

/** Same as useRasterInfo for several inputs; only resolved, affected entries appear in the map. */
export function useRasterInfos(entries: { id: string; url: string | null | undefined }[]): Map<string, RasterInfo> {
  const sig = entries.map((e) => `${e.id}\n${e.url ?? ""}`).join("\n\n");
  const [state, setState] = useState<{ sig: string; map: Map<string, RasterInfo> }>({ sig: "", map: new Map() });
  useEffect(() => {
    let live = true;
    void Promise.all(entries.map(async (e) => [e.id, e.url ? await load(e.url) : null] as const)).then((rows) => {
      if (!live) return;
      const map = new Map<string, RasterInfo>();
      for (const [id, info] of rows) if (info) map.set(id, info);
      setState({ sig, map });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return state.sig === sig ? state.map : new Map();
}
