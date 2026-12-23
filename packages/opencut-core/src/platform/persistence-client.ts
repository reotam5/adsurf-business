import type { VedHistoryAction, VedHistoryState } from "./history-client.js";
// Seam: VED project persistence client for the AdSurf host.
//
// The fork's StorageService persists projects + media blobs to
// IndexedDB/OPFS under per-user local databases. AdSurf instead owns
// project state server-side: one VED project entity per canvas node
// (DSN v3 section 9), reached through the app/video-edit application
// functions exposed as HTTP routes and MCP tools.
//
// This module is the fork-side client of that entity. It is the ONLY place
// the fork talks to the host API; the fork's StorageService keeps running
// with its local adapters as a scratch/cache layer (media bytes via the
// same-origin media proxy, OPFS cache), but durable save/load goes here.
//
// Contract mirrors save_workflow: optimistic concurrency with
// expectedVersion INSIDE the mutation, 409 version_conflict on race.
// Mutations follow the graph-operations.ts op-list idiom: ordered ops per
// call, server applies them to the stored project document with the same
// command semantics the local CommandManager uses.

export type VedProjectRef = {
  workflowId: string;
  nodeId: string;
};

// Server DTO (app/video-edit.ts v2): the per-node edit entity.
export type VedProjectEnvelope = VedHistoryState & {
  replayed?: boolean;
  resolvedMedia?: Record<
    string,
    {
      id: string;
      kind: string;
      name: string;
      mimeType: string;
      url?: string;
      mediaUrl?: string;
      mediaMetadata?: {
        durationSeconds?: number | null;
        duration?: number;
        width?: number | null;
        height?: number | null;
      };
    }
  >;

  // SerializedProject from "../services/storage/types.js" - the fork's own
  // project document shape, stored verbatim so local load/save round-trips.
  document: unknown;
  // Monotonic entity version: 0 = no row yet (empty document), first edit = 1.
  version: number;
  // Content hash of the COMPLETE edit (server-side stable serialization).
  editRevision: string;
};

// Ops are the canonical 48-op vocabulary (platform/command-ops.ts), applied
// server-side by the SAME reducer the UI commands use
// (platform/document-ops.ts) - no translation, no mirrored semantics.
export type VedEditOp = { op: string } & Record<string, unknown>;

export class VedVersionConflictError extends Error {
  constructor(public readonly currentVersion: number) {
    super("version_conflict");
  }
}

export class VedHistoryConflictError extends VedVersionConflictError {
  constructor(
    currentVersion: number,
    public readonly currentHistoryHead: number,
  ) {
    super(currentVersion);
    this.message = "history_head_conflict";
  }
}

export class VedApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type VedPersistenceConfig = {
  // Base URL of the AdSurf API (same origin in prod; VITE_API_URL in dev).
  apiBase: string;
  // Injects the host's authenticated fetch (credentials/headers).
  fetchFn: typeof fetch;
};

async function request<T>(cfg: VedPersistenceConfig, path: string, init: RequestInit): Promise<T> {
  const res = await cfg.fetchFn(`${cfg.apiBase}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as {
      error?: { currentVersion?: number; currentHistoryHead?: number; code?: string; message?: string };
    } | null;
    if (body?.error?.code === "history_head_conflict")
      throw new VedHistoryConflictError(body.error.currentVersion ?? -1, body.error.currentHistoryHead ?? -1);
    if (!body?.error?.code || body.error.code === "version_conflict")
      throw new VedVersionConflictError(body?.error?.currentVersion ?? -1);
    throw new VedApiError(409, body.error.code, body.error.message ?? "History request failed");
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new VedApiError(res.status, body?.error?.code ?? "internal_error", body?.error?.message ?? res.statusText);
  }

  return (await res.json()) as T;
}

/** Minimal structural view of the canonical node-run DTO - the fields the
 *  VED render publish path reads. The full canonical Run type stays in
 *  apps/web; consumers pass the object through opaquely. */
export interface VedNodeRun {
  id: string;
  status?: string;
  output?: { assets?: Array<{ id: string }> } | null;
  [key: string]: unknown;
}

// Routes mirror the app/video-edit v2 surface; HIS owns final mounting.
export function vedPersistence(cfg: VedPersistenceConfig) {
  const base = (ref: VedProjectRef) =>
    `/api/studio/workflows/${encodeURIComponent(ref.workflowId)}/video-edit/${encodeURIComponent(ref.nodeId)}`;
  return {
    load: (ref: VedProjectRef) => request<VedProjectEnvelope>(cfg, base(ref), { method: "GET" }),
    // Full-document replace (saveWorkflow idiom: whole-document save with
    // optimistic version). Used by the storage adapter's debounced save and
    // for hydration; granular editing goes through applyOps.
    save: (
      ref: VedProjectRef,
      document: unknown,
      expectedVersion: number,
      history: { expectedHistoryHead: number; action?: VedHistoryAction },
    ) =>
      request<VedProjectEnvelope>(cfg, base(ref), {
        method: "PUT",
        body: JSON.stringify({ document, expectedVersion, ...history }),
      }),
    applyOps: (
      ref: VedProjectRef,
      ops: VedEditOp[],
      expectedVersion: number,
      expectedWorkflowVersion?: number,
      expectedConnectedSources?: Array<{ edgeId: string; sourceNodeId: string; runId?: string; assetId: string }>,
      expectedHistoryHead?: number,
      action?: VedHistoryAction,
    ) =>
      request<VedProjectEnvelope>(cfg, base(ref), {
        method: "PUT",
        body: JSON.stringify({
          ops,
          expectedVersion,
          ...(expectedHistoryHead !== undefined ? { expectedHistoryHead } : {}),
          ...(action ? { action } : {}),
          ...(expectedWorkflowVersion !== undefined ? { expectedWorkflowVersion } : {}),
          ...(expectedConnectedSources !== undefined ? { expectedConnectedSources } : {}),
        }),
      }),
    render: (ref: VedProjectRef, params: { format?: string; quality?: string; fps?: number; includeAudio?: boolean }) =>
      request<{ jobId: string; status: string; projectVersion: number }>(cfg, `${base(ref)}/render`, {
        method: "POST",
        body: JSON.stringify(params),
      }),
    cancelRender: (ref: VedProjectRef, jobId: string) =>
      request<{ status: string }>(cfg, `${base(ref)}/render/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),
    // Canonical node history (HIS v13 area 5): the render->node-output
    // publish path finds the finished run here before handing it to the
    // canonical onAnnotatedRun publish hook.
    nodeRuns: (ref: VedProjectRef) =>
      request<{ runs: VedNodeRun[] }>(
        cfg,
        `/api/studio/workflows/${encodeURIComponent(ref.workflowId)}/nodes/${encodeURIComponent(ref.nodeId)}/runs`,
        { method: "GET" },
      ),
    renderStatus: (ref: VedProjectRef, jobId: string) =>
      request<{
        status: string;
        outputAssetId?: string | null;
        outputRunId?: string | null;
        errorCode?: string | null;
        errorMessage?: string | null;
      }>(cfg, `${base(ref)}/render/${encodeURIComponent(jobId)}`, { method: "GET" }),
  };
}
