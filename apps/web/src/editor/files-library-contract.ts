// Private Files descriptor. Server owns asset kind/identity and signed URL.
// Missing timing/dimensions/probe metadata is intentionally not fabricated.
export type FileLibraryAsset = {
  id: string;
  kind: "image" | "video" | "audio" | "document" | "midi";
  source: "upload" | "generated";
  name: string;
  mimeType: string;
  sizeBytes: number;
  stale: boolean;
  createdAt: string;
  expiresAt: string | null;
  previewUrl: string;
  previewExpiresAt: string;
  reusable: boolean;
  unavailableReason: string | null;
  // Owning project (workflow). null = upload/legacy asset with no project folder.
  workflowId: string | null;
};

export type FileLibraryPage = { assets: FileLibraryAsset[]; nextCursor: string | null };

export type FileLibraryLoader = (
  query: { cursor?: string; source?: "upload" | "generated" },
  signal: AbortSignal,
) => Promise<FileLibraryPage>;

export const FILE_LIBRARY_DRAG_TYPE = "application/x-adsurf-library-asset";

export type FileLibraryDrag = { version: 1; assetId: string; contextKey: string };

export function fileLibraryDragData(asset: FileLibraryAsset, contextKey: string, now = Date.now()): string | null {
  if (
    !asset.reusable ||
    asset.stale ||
    !contextKey ||
    !Number.isFinite(Date.parse(asset.previewExpiresAt)) ||
    Date.parse(asset.previewExpiresAt) <= now ||
    (asset.expiresAt !== null && (!Number.isFinite(Date.parse(asset.expiresAt)) || Date.parse(asset.expiresAt) <= now))
  )
    return null;
  return JSON.stringify({ version: 1, assetId: asset.id, contextKey } satisfies FileLibraryDrag);
}

export function resolveFileLibraryDrop(
  raw: string,
  expectedContextKey: string,
  assets: readonly FileLibraryAsset[],
  now = Date.now(),
): FileLibraryAsset | null {
  if (raw.length > 1024 || !expectedContextKey) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (
    Object.keys(d).length !== 3 ||
    d.version !== 1 ||
    d.contextKey !== expectedContextKey ||
    typeof d.assetId !== "string"
  )
    return null;
  const asset = assets.find((a) => a.id === d.assetId);
  // Caller must additionally fence current user/workflow/epoch/publish state,
  // and server validates ownership on graph save. Never consume payload URLs.
  return asset && fileLibraryDragData(asset, expectedContextKey, now) ? asset : null;
}
