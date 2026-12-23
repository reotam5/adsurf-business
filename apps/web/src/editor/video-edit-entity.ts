// video-edit-entity.ts - shared helpers for the VED UI surfaces.
import {
  vedPersistence,
  type VedPersistenceConfig,
  type VedProjectRef,
} from "opencut-core/platform/persistence-client.js";

export type { VedProjectRef };

// The fork project key the entity maps to inside the editor session.
export function vedProjectKey(ref: VedProjectRef): string {
  return `ved-${ref.workflowId}-${ref.nodeId}`;
}

// Web-side transport config: house api.ts idiom (BASE + credentials include).
export const vedApiBase: string = import.meta.env.VITE_API_URL || "";

export const vedFetchFn: typeof fetch = (input, init) => fetch(input, { credentials: "include", ...init });

export const vedPersistenceConfig: VedPersistenceConfig = {
  apiBase: vedApiBase,
  fetchFn: vedFetchFn,
};

export const vedEntity = vedPersistence(vedPersistenceConfig);

// Media bridge (web half): VED editor media elements load bytes through the
// house media proxy - objectKey-encoded path + ?workflow= binding, ACL'd by
// canReadMediaKey with the VED refs loader (server half in
// host/asset-media-route.ts). Matches the 3153 canonical route shape.
export function vedMediaUrlFor(objectKey: string, workflowId: string, apiBase: string = vedApiBase): string {
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  return `${apiBase}/api/studio/media/${encoded}?workflow=${encodeURIComponent(workflowId)}`;
}

// Intake derivation for the compact node (HIS v7 blocker 6, v9 point 2): the
// panel fetches the THREE real envelopes - workflow (persisted graph +
// server-resolved uploadAssets + missingAssets), runs (generated-node output
// DTOs), and the video-edit document (saved mediaAssets refs + server-resolved
// resolvedMedia) - and derives wired media sources via collectVedIntakeSources.
export async function loadVedIntakeSources(
  ref: VedProjectRef,
): Promise<import("./video-edit-intake.js").VedIntakeSource[]> {
  return (await loadVedIntakeSnapshot(ref)).sources;
}

export async function loadVedIntakeSnapshot(
  ref: VedProjectRef,
): Promise<{ sources: import("./video-edit-intake.js").VedIntakeSource[]; workflowVersion: number }> {
  const { collectVedIntakeSources } = await import("./video-edit-intake.js");
  const wf = encodeURIComponent(ref.workflowId);
  const [wfRes, runsRes, docRes] = await Promise.all([
    vedFetchFn(`${vedApiBase}/api/studio/workflows/${wf}`, undefined),
    vedFetchFn(`${vedApiBase}/api/studio/workflows/${wf}/runs`, undefined),
    vedFetchFn(`${vedApiBase}/api/studio/workflows/${wf}/video-edit/${encodeURIComponent(ref.nodeId)}`, undefined),
  ]);
  if (!wfRes.ok) throw new Error(`workflow load failed: ${wfRes.status}`);
  if (!docRes.ok) throw new Error(`video-edit document load failed: ${docRes.status}`);
  // Runs are additive (generated-node sources); a runs failure must not
  // silently drop generated inputs, so it is fatal too.
  if (!runsRes.ok) throw new Error(`workflow runs load failed: ${runsRes.status}`);
  const wfBody = (await wfRes.json()) as {
    workflow?: {
      version?: number;
      graph?: {
        nodes?: import("./video-edit-intake.js").VedGraphNode[];
        edges?: import("./video-edit-intake.js").VedGraphEdge[];
      };
    };
    uploadAssets?: Record<string, import("./video-edit-intake.js").VedUploadAssetEntry>;
    missingAssets?: string[];
  };
  const runsBody = (await runsRes.json()) as { runs?: import("./video-edit-intake.js").VedRunEntry[] };
  const docBody = (await docRes.json()) as {
    document?: { mediaAssets?: import("./video-edit-intake.js").VedDocumentRef[] };
    resolvedMedia?: Record<string, import("./video-edit-intake.js").VedUploadAssetEntry>;
  };
  const graph = wfBody.workflow?.graph ?? {};
  if (!(graph.nodes ?? []).some((n) => n.id === ref.nodeId)) {
    throw new Error(`video_edit node ${ref.nodeId} missing from the workflow graph`);
  }

  const sources = collectVedIntakeSources({
    graph,
    nodeId: ref.nodeId,
    uploadAssets: wfBody.uploadAssets ?? {},
    missingAssets: wfBody.missingAssets ?? [],
    runs: runsBody.runs ?? [],
    documentRefs: docBody.document?.mediaAssets ?? [],
    resolvedMedia: docBody.resolvedMedia ?? {},
  });
  if (!Number.isSafeInteger(wfBody.workflow?.version)) throw new Error("Workflow version is unavailable");
  return { sources, workflowVersion: wfBody.workflow!.version! };
}
