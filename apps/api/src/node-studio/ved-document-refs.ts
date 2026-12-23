// node-studio/ved-document-refs.ts
// NEUTRAL VED document reference extraction + entity identity. No imports
// from app/ or the fork: graph-asset-references.ts (lifetime/delete/copy/
// publication/media-ACL) and app/video-edit.ts (mutation API) both import
// THIS module, which keeps the dependency acyclic (HIS v5 review point 8).
// Lenient by design: inventory scans must never throw on a malformed row;
// strict validation lives in app/video-edit.ts's mediaAssetMapOf.
// Document shape contract: mediaAssets is an ARRAY of
// { id: forkMediaId, assetId: studio asset UUID, kind?, name? }.

export interface VedDocumentRefLike {
  mediaAssets?: unknown;
}

/** All studio asset ids referenced by a VED project document (lenient). */
export function vedDocumentAssetIds(document: VedDocumentRefLike | null | undefined): string[] {
  const list = (document as VedDocumentRefLike | null | undefined)?.mediaAssets;
  if (!Array.isArray(list)) return [];
  const ids = new Set<string>();
  for (const entry of list) {
    const assetId = (entry as { assetId?: unknown } | null | undefined)?.assetId;
    if (typeof assetId === "string" && assetId) ids.add(assetId);
  }

  return [...ids];
}

/** The one stable identity for a node-bound VED project (web StorageService key and document metadata.id). */
export function vedProjectKeyOf(workflowId: string, nodeId: string): string {
  return `ved-${workflowId}-${nodeId}`;
}

export interface VedNodeDocument {
  nodeId: string;
  document: unknown;
}
