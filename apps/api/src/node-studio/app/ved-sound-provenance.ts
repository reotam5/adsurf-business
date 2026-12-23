// Fixed, source-reviewed CC0 inventory. Never trust license/source fields from
// a request body. Only exact owned bytes digest+size+MIME identify an entry.
import { STARTER_CATALOG } from "opencut-core/sounds/starter-catalog-data.js";
const starterSounds = STARTER_CATALOG.items;

type Asset = {
  id: string;
  userId: string;
  kind: string;
  contentSha256: string | null;
  sizeBytes: number;
  contentType: string;
};

export function normalizeVedSoundSources(document: unknown, ownerId: string, assets: Asset[]): unknown {
  const doc = document as { mediaAssets?: Array<Record<string, unknown> & { assetId?: string }> };
  if (!Array.isArray(doc.mediaAssets)) return document;
  return {
    ...doc,
    mediaAssets: doc.mediaAssets.map((ref) => {
      const { catalogSource: _untrusted, ...base } = ref;
      const asset = assets.find((a) => a.id === ref.assetId && a.userId === ownerId);
      const item =
        asset?.kind === "audio"
          ? starterSounds.find(
              (item) =>
                item.sha256 === asset.contentSha256 &&
                item.bytes === asset.sizeBytes &&
                item.mimeType === asset.contentType,
            )
          : undefined;
      if (!item) return base;
      return {
        ...base,
        catalogSource: {
          catalog: item.catalog,
          catalogId: item.id,
          creator: item.creator,
          sourceUrl: item.sourceUrl,
          license: item.license,
          licenseUrl: item.licenseUrl,
          packVersion: item.packVersion,
          packSha256: item.packSha256,
          sourceMember: item.sourceMember,
          sourceSha256: item.sourceSha256,
          sha256: item.sha256,
          transformation: item.transformation,
        },
      };
    }),
  };
}
