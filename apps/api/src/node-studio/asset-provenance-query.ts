import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { studioAssets } from "../db/node-studio-schema.js";

// Shared query analogue of strict classifier. Applied BEFORE cursor/LIMIT/sign.
// No legacy or copied acquisition is eligible for this new library surface.
export function libraryAcquisitionScope(generationOnly = false) {
  const recorded = and(
    isNotNull(studioAssets.acquisitionRecordedAt),
    sql`isfinite(${studioAssets.acquisitionRecordedAt})`,
  );
  const noCopy = and(isNull(studioAssets.copiedFromAssetId), isNull(studioAssets.copiedViaWorkflowId));
  const generated = and(
    eq(studioAssets.acquisitionKind, "generation"),
    eq(studioAssets.source, "generated"),
    isNotNull(studioAssets.runId),
    isNotNull(studioAssets.workflowId),
    noCopy,
  );
  return and(
    recorded,
    generationOnly
      ? generated
      : or(
          generated,
          and(
            eq(studioAssets.acquisitionKind, "direct_upload"),
            eq(studioAssets.source, "upload"),
            isNull(studioAssets.runId),
            isNull(studioAssets.workflowId),
            noCopy,
          ),
          // Saved outputs: upload-shaped rows with single-asset lineage, admitted like uploads.
          and(
            eq(studioAssets.acquisitionKind, "saved_output"),
            eq(studioAssets.source, "upload"),
            isNull(studioAssets.runId),
            isNull(studioAssets.workflowId),
            isNotNull(studioAssets.copiedFromAssetId),
            isNull(studioAssets.copiedViaWorkflowId),
          ),
        ),
  );
}
