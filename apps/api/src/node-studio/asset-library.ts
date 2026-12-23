import { previewUrlFor } from "./media-admission.js";
import { publicCapabilityAsset } from "./capability-asset-view.js";
import { acquisitionEligibleForLibrary, type AssetProvenanceRow } from "./asset-provenance.js";
// Read-only private library policy. No storage writes, provider calls or billing.
import { StudioError } from "./types.js";

export const ASSET_LIBRARY_PAGE_SIZE = 36;
/** Single kind scope for the library query and the page filter, so they cannot drift. */
export const LIBRARY_KINDS = ["image", "video", "audio", "document", "midi"] as const;
export const ASSET_LIBRARY_URL_TTL_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssetLibraryQuery = { cursor?: string; source?: "upload" | "generated" };

export function parseAssetLibraryQuery(query: unknown): AssetLibraryQuery {
  if (!query || typeof query !== "object" || Array.isArray(query))
    throw new StudioError(400, "invalid_asset_query", "ファイル一覧の条件が不正です。");
  const q = query as Record<string, unknown>;
  if (Object.keys(q).some((k) => k !== "cursor" && k !== "source"))
    throw new StudioError(400, "invalid_asset_query", "ファイル一覧の条件が不正です。");
  if (q.cursor !== undefined && (typeof q.cursor !== "string" || !UUID.test(q.cursor)))
    throw new StudioError(400, "invalid_asset_query", "ファイル一覧の条件が不正です。");
  if (q.source !== undefined && q.source !== "upload" && q.source !== "generated")
    throw new StudioError(400, "invalid_asset_query", "ファイル一覧の条件が不正です。");
  return {
    ...(q.cursor ? { cursor: q.cursor as string } : {}),
    ...(q.source ? { source: q.source as "upload" | "generated" } : {}),
  };
}

export type LibraryRow = AssetProvenanceRow & {
  id: string;
  userId: string;
  kind: string;
  source: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  stale: boolean;
  contentSha256: string | null;
  mediaMetadata: unknown;
  createdAt: Date;
  expiresAt: Date | null;
  uploadedViaWorkflowId?: string | null;
};

export type LibraryAsset = {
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
  workflowId: string | null;
  capabilityAsset: ReturnType<typeof publicCapabilityAsset>;
};

export type LibraryPage = { assets: LibraryAsset[]; nextCursor: string | null };

export async function assetLibraryPage(
  rows: LibraryRow[],
  userId: string,
  now: Date,
  sign: (key: string, ttl: number) => Promise<string>,
  currentGeneratedAsset?: (assetId: string) => Promise<boolean>,
  clock: () => number = Date.now,
  folderOf?: (assetId: string) => string | null,
): Promise<LibraryPage> {
  // Query is owner-scoped. Fail closed if an adapter ever violates that promise.
  if (rows.length > ASSET_LIBRARY_PAGE_SIZE + 1 || rows.some((r) => r.userId !== userId))
    throw new StudioError(500, "asset_library_scope", "ファイル一覧を取得できません。");
  const eligible = rows.filter(
    (r) =>
      acquisitionEligibleForLibrary(r) &&
      (!r.expiresAt || r.expiresAt.getTime() > now.getTime()) &&
      (LIBRARY_KINDS as readonly string[]).includes(r.kind) &&
      ["upload", "generated"].includes(r.source),
  );
  const page = eligible.slice(0, ASSET_LIBRARY_PAGE_SIZE);
  const assets: LibraryAsset[] = [];
  for (const r of page) {
    const generatedCurrent = r.source !== "generated" || !!(await currentGeneratedAsset?.(r.id));
    // User-settled (2026-11-08): generated outputs stay reusable until expiry
    // irrespective of output currency; expiry is enforced above for both kinds.
    const reusable = !r.stale && (r.source !== "generated" || generatedCurrent);
    const mintAt = clock();
    const ttl = Math.min(
      ASSET_LIBRARY_URL_TTL_SECONDS,
      r.expiresAt ? Math.floor((r.expiresAt.getTime() - mintAt) / 1000) : ASSET_LIBRARY_URL_TTL_SECONDS,
    );
    if (ttl < 1) continue;
    const previewUrl = r.stale ? "" : previewUrlFor(r, await sign(r.objectKey, ttl));
    // A delayed signer must not publish a URL after asset expiry.
    if (r.expiresAt && r.expiresAt.getTime() <= clock()) continue;
    assets.push({
      id: r.id,
      kind: r.kind as LibraryAsset["kind"],
      source: r.source as LibraryAsset["source"],
      name: r.fileName,
      mimeType: r.contentType,
      sizeBytes: r.sizeBytes,
      capabilityAsset: publicCapabilityAsset(r),
      workflowId: r.workflowId ?? r.uploadedViaWorkflowId ?? folderOf?.(r.id) ?? null, // FIL: owning workflow, explicit upload origin, then actual single reference; never a guessed origin
      stale: r.stale || !generatedCurrent,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt?.toISOString() ?? null,
      previewUrl,
      previewExpiresAt: new Date(Math.min(mintAt + ttl * 1000, r.expiresAt?.getTime() ?? Infinity)).toISOString(),
      reusable,
      unavailableReason: r.stale
        ? "このファイルは現在利用できません。"
        : !generatedCurrent
          ? "現在の出力か確認できないため、入力として追加できません。"
          : null,
    });
  }

  return { assets, nextCursor: eligible.length > ASSET_LIBRARY_PAGE_SIZE ? page[page.length - 1].id : null };
}
