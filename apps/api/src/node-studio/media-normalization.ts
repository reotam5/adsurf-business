// Upload-format normalization map + derivative lookup. Uploads whose container
// no current model slot consumes (provider-documented input rules, see
// execution.ts MEDIA_RULES) are transcoded behind the scenes at upload time by
// the contained converter. The ORIGINAL upload is always stored and kept; the
// derivative is only a model-facing representation of the same user bytes and
// is hidden from the asset library (asset-library-routes.ts).
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets } from "../db/node-studio-schema.js";
import type { ConvertTarget } from "./media-convert.js";

export const NORMALIZATION_TARGETS: Record<string, { target: ConvertTarget; contentType: string; ext: string }> = {
  "image/heic": { target: "image-jpeg", contentType: "image/jpeg", ext: "jpg" },
  "image/heif": { target: "image-jpeg", contentType: "image/jpeg", ext: "jpg" },
  "image/avif": { target: "image-jpeg", contentType: "image/jpeg", ext: "jpg" },
  "video/webm": { target: "video-mp4", contentType: "video/mp4", ext: "mp4" },
  "audio/flac": { target: "audio-aac", contentType: "audio/aac", ext: "aac" },
};

// Latest usable model-facing derivative of a user asset, or null. Derivatives
// are created at upload time by the contained converter and probe-verified
// like any upload; only same-owner, live rows bind.
export async function normalizedDerivativeFor(asset: { id: string; userId: string }, acceptedTypes: string[]) {
  const [row] = await db
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.normalizedFromAssetId, asset.id),
        eq(studioAssets.userId, asset.userId),
        eq(studioAssets.stale, false),
        inArray(studioAssets.contentType, acceptedTypes),
      ),
    )
    .orderBy(desc(studioAssets.createdAt))
    .limit(1);
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}
