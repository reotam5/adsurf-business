import { publicQuote, publicEstimate } from "./public-provider-view.js";
import { assertVedIncrementalSchemaReady } from "./ved-schema-readiness.js";
import { GenerationLimitError } from "../node-billing/generation-limits.js";
import { imageModelDef } from "../image-models.js";
import { planValueEnabled, quoteImageAllowance } from "../node-billing/plan-value.js";
import { requireModelEnabled } from "./admin-state.js";
import { availableResultActions, prepareResultAction } from "./result-actions.js";
import { CapabilityValidationError, capabilityValidationErrorBody } from "./capability-evaluator.js";
import { qualifiedQuoteEstimate } from "./quote-estimate-policy.js";
import {
  capabilityMediaResultIdentity,
  resolveSelectedCapabilityPreview,
  type PublicCapabilityResultPreview,
} from "./capability-results.js";
import { publicCapabilityOutput } from "./capability-results.js";
import { orderedOutputAssets, canonicalPrimaryMissing } from "./output-assets.js";
import { publicationFingerprint, publishedWorkflow } from "./marketplace-publications.js";
import { registerAssetReuseRoutes } from "./asset-reuse-routes.js";
import { registerNodeHistoryRoutes } from "./history-routes.js";
// /api/studio routes for the node-studio revamp. Registered by the lead's
// staging entry: registerNodeStudioRoutes(app, { billing }).
// Contract: docs/node-studio/coordination.md. Access rules: access.ts.
// Money paths go through the injected BillingService only (node-billing owns
// ledger/purchases); this module never imports payment code.
import {
  guardAdmissionAssets,
  currentGeneratedReferences,
  graphAssetIds,
  vedSnapshotAssetIds,
} from "./graph-asset-references.js";
import { validateAssetVersionIds } from "./annotation-routes.js";
import { registerAssetLibraryRoutes } from "./asset-library-routes.js";
import { registerVedFontRoutes } from "./ved-font-routes.js";
import { registerAssetDeleteRoutes } from "./asset-delete-routes.js";
import { registerAssetMediaRoutes, registerSharedMediaRoutes } from "./asset-media-route.js";
import { registerAssetRasterRoutes } from "./asset-raster-route.js";
import { registerVideoEditRoutes } from "./video-edit-routes.js"; // VED (HIS v10 point 9)
import { registerVedSoundFavoritesRoutes } from "./ved-sound-favorites-routes.js"; // VED sound favorites (issue #5 parity)
import { uploadAcquisition, workflowCopyAcquisition } from "./asset-provenance.js";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  studioMarketplacePublications,
  studioAssets,
  studioNodeRuns,
  studioReports,
  studioUserSuspensions,
  studioWorkflows,
  studioWorkflowViews,
} from "../db/node-studio-schema.js";
import { users } from "../db/schema.js";
import {
  accessError,
  accessFor,
  canRun,
  canView,
  getSessionUser,
  isAdminUser,
  loadWorkflow,
  lookupStudioWorkflow,
  requireAdmin,
  requireNotSuspended,
  requireUser,
  toWorkflowFull,
  toWorkflowRestricted,
  type SessionUser,
  type WorkflowRow,
  ensureShareId,
} from "./access.js";
import {
  getCatalog as getCatalogForSurfaces,
  createWorkflow,
  saveWorkflow,
  deleteWorkflow,
  copyWorkflow,
  publishWorkflow,
  renameWorkflow,
} from "./app/workflows.js";
import { runDto as sharedRunDto } from "./app/run-dto.js";
import { unimplementedBilling, type BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioCatalog, studioModel } from "./catalog.js";
import { isOperationModel } from "./operations.js";
import {
  nodeFreeProviderPolicy,
  quoteFreeProviderAction,
  validateCapabilityQuoteInput,
  validateQuoteInputs,
  validateContainedComposeParameters,
  containedComposeConfigured,
  composeAdmissionBlocked,
  validateVideoQuoteInput,
  validateOperationQuoteInput,
  validateSunoQuoteInput,
  validateImageQuoteInput,
  resolveMentionQuote,
  quoteEffectivePrompt,
  quoteBindingHash,
  lockWorkflowForOutput,
  runCurrentForNode,
  startNodeRun,
  startStudioRunner,
  withStorageQuota,
  assetOutputIndex,
  orderRunAssets,
} from "./execution.js";
import { validateLlmParameters } from "../chat-models.js";
import { videoModelDef } from "../video-models.js";
import { findSavedPaymentMethod } from "../node-billing/recovery.js";
import { composeEnabled } from "./compose.js";
import { studioRunsEnabled } from "./providers/registry.js";
import { copyObject, deleteObject, putBytes, signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody, type RunDto, type StudioGraph } from "./types.js";

import { publicCapabilityAsset } from "./capability-asset-view.js";
import { inspectStoredCapabilityInputs } from "./capability-inputs.js";
import { assetMediaMetadata, inspectMediaBytes, type ContainedMediaProbe, type MediaKind } from "./media-metadata.js";
import { convertMediaBytes, type ContainedMediaConverter } from "./media-convert.js";
import { NORMALIZATION_TARGETS } from "./media-normalization.js";
import {
  extForMime,
  svgPrefilterIssue,
  uploadMaxBytes,
  documentProbeHint,
  documentMagicOk,
  canonicalMime,
  uploadKindOf,
  documentUploadMimes,
  uploadPolicyProjection,
} from "./media-formats.js";
import { reserveUpload, type UploadReservation } from "./upload-budget.js";
import { requireStudioPrincipal } from "./app/context.js";
import { requireSurvey } from "./onboarding-state.js";
import { requireAppSubscription } from "./subscription-access.js";
import { inspectAssetBytes, previewUrlFor } from "./media-admission.js";
export type NodeStudioDeps = {
  billing?: BillingService;
  mediaProbe?: ContainedMediaProbe;
  mediaConverter?: ContainedMediaConverter;
  // Cash checkout capability for sale DTOs (node-billing owns the policy/env facts; the
  // server adapter wires workflowCheckoutCapability). Absent = fail closed unavailable.
  saleCapability?: () => { enabled: boolean; note?: string | null };
};

export { lookupStudioWorkflow }; // lead wires this into registerNodeBillingRoutes deps

function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof GenerationLimitError)
    return reply
      .code(429)
      .header("Retry-After", error.retryAfterSeconds)
      .send({
        error: {
          code: error.code,
          message: error.message,
          retryAfterSeconds: error.retryAfterSeconds,
          dimension: error.dimension,
        },
      });
  if (error instanceof CapabilityValidationError) return reply.code(400).send(capabilityValidationErrorBody(error));
  if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
  const e = error as any;
  if (e && typeof e.code === "string" && typeof e.statusCode === "number") {
    return reply
      .code(e.statusCode)
      .send({ error: { code: e.code, message: String(e.message ?? "エラーが発生しました。") } });
  }

  throw error;
}

// Simple in-memory fixed-window rate limits (per instance) for public surfaces.
function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }

    hits.set(key, [...recent, now]);
    return true;
  };
}

const reportLimit = rateLimiter(10, 60 * 60 * 1000); // 10 reports/hour/IP
const uploadLimit = rateLimiter(30, 60 * 1000); // 30 uploads/min/user

// Verify actual bytes, not just the declared mimetype (v2 security review).
function matchesMagicBytes(bytes: Buffer, mimeType: string): boolean {
  const b = bytes;
  const has = (sig: number[], offset = 0) => sig.every((v, i) => b.length > offset + i && b[offset + i] === v);
  switch (mimeType) {
    case "image/png":
      return has([0x89, 0x50, 0x4e, 0x47]);
    case "image/jpeg":
      return has([0xff, 0xd8, 0xff]);
    case "image/webp":
      return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x45, 0x42, 0x50], 8);
    case "image/gif":
      return has([0x47, 0x49, 0x46, 0x38]);
    case "image/svg+xml":
      return svgPrefilterIssue(b) === null;
    // ISO-BMFF family (mp4/m4a/mov share the ftyp box); the contained probe
    // re-validates the actual streams, so the brand is not pinned here.
    case "video/mp4":
    case "video/quicktime":
    case "audio/mp4":
    case "audio/x-m4a":
    case "audio/m4a":
      return has([0x66, 0x74, 0x79, 0x70], 4);
    // EBML header covers Matroska and WebM (WebM is an EBML subset).
    case "video/x-matroska":
    case "video/webm":
      return has([0x1a, 0x45, 0xdf, 0xa3]);
    case "audio/mpeg":
      return has([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "audio/wav":
    case "audio/x-wav":
    case "audio/wave":
      return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x41, 0x56, 0x45], 8);
    case "audio/ogg":
    case "audio/oga":
      return has([0x4f, 0x67, 0x67, 0x53]);
    case "audio/aac":
      return has([0x41, 0x44, 0x49, 0x46]) || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0);
    // HEIF stills are ISO-BMFF too (ftyp); heic/heif/avif brands are separated
    // by the contained probe via libheif. FLAC has its own stream marker.
    case "image/heic":
    case "image/heif":
    case "image/avif":
      return has([0x66, 0x74, 0x79, 0x70], 4);
    case "audio/flac":
    case "audio/x-flac":
      return has([0x66, 0x4c, 0x61, 0x43]);
    default:
      return documentMagicOk(mimeType, b); // table-driven document families (pdf/ole2/zip/text)
  }
}

// Admitted upload types -> media kind. Only containers the contained probe
// (ffprobe worker) can actually parse are listed for image/video/audio; it
// re-verifies bytes. Documents (PDF) skip the contained probe entirely - an
// ffprobe pass is meaningless for them - and are admitted on the declared
// type plus the %PDF magic-bytes check, stored with a direct byte sha256
// (HIS boundary 2026-11-09: a document path must never masquerade as
// image/video/audio or ride the ffprobe pipeline).
const UPLOAD_TYPES: Record<string, string> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/webp": "image",
  "image/gif": "image",
  "image/svg+xml": "image",
  "video/mp4": "video",
  "video/quicktime": "video",
  "video/x-matroska": "video",
  "video/webm": "video",
  "audio/mpeg": "audio",
  "audio/wav": "audio",
  "audio/x-wav": "audio",
  "audio/wave": "audio",
  "audio/ogg": "audio",
  "audio/oga": "audio",
  "audio/aac": "audio",
  "audio/mp4": "audio",
  "audio/x-m4a": "audio",
  "audio/m4a": "audio",
  // Containers no model slot consumes directly: admitted, stored as-is and
  // transcoded behind the scenes (media-normalization.ts).
  "image/heic": "image",
  "image/heif": "image",
  "image/avif": "image",
  "audio/flac": "audio",
  "audio/x-flac": "audio",
  // Documents (PDF only): the documented document input type on the
  // gemini chat endpoints (docs.kie.ai/market/gemini/*, fetched 2026-11-09).
  "application/pdf": "document",
  ...Object.fromEntries(documentUploadMimes().map((m) => [m, uploadKindOf(m) ?? "document"])),
};

// m4a aliases share the mp4 container; wav/oga aliases share the canonical
// container types the provider input rules (execution.ts MEDIA_RULES) match.
const CANONICAL_UPLOAD_TYPE: Record<string, string> = {
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/oga": "audio/ogg",
  "audio/x-flac": "audio/flac",
};

// Per-kind upload caps mirror the largest provider input limits (MEDIA_RULES:
// seedance frames 30MB, reference audio 15MB, reference video 200MB).
// document: 32MiB is APP policy (matches the LLM image per-file app bound);
// the exact-endpoint docs state no document size limit, so no provider
// number is claimed here.
const UPLOAD_KIND_MAX_BYTES: Record<string, number> = {
  image: 30_000_000,
  audio: 15_000_000,
  video: 200_000_000,
  document: 33_554_432,
};

const UPLOAD_EXT: Record<string, string> = { "video/quicktime": "mov", "video/x-matroska": "mkv", "audio/mp4": "m4a" };

// The single runDto implementation lives in app/run-dto.ts (shared with the MCP
// endpoint via app/generation.ts). This wrapper preserves the local call sites;
// the body there is this file's former runDto, moved verbatim.
async function runDto(
  run: typeof studioNodeRuns.$inferSelect,
  user: SessionUser,
  billing: BillingService,
  retainedPreview = false,
): Promise<RunDto> {
  return sharedRunDto(run, user, billing, retainedPreview);
}

async function requireRunAccess(user: SessionUser, workflow: WorkflowRow, billing: BillingService) {
  if (workflow.ownerId !== user.id && !isAdminUser(user))
    throw new StudioError(403, "import_required", "公開版をコピーしてから実行してください。");
  const access = await accessFor(user, workflow, billing);
  if (!canRun(access)) throw accessError(access);
  return access;
}

export function registerNodeStudioRoutes(app: FastifyInstance, deps: NodeStudioDeps = {}) {
  const billing = deps.billing ?? unimplementedBilling;
  registerAssetLibraryRoutes(app);
  registerAssetDeleteRoutes(app);
  registerAssetReuseRoutes(app, billing);
  registerNodeHistoryRoutes(app, { billing });
  registerAssetMediaRoutes(app, billing);
  registerSharedMediaRoutes(app);
  registerAssetRasterRoutes(
    app,
    billing,
    () => deps.mediaConverter,
    () => deps.mediaProbe,
  );
  const saleCap = () => deps.saleCapability?.() ?? { enabled: false, note: "購入機能はまだ接続されていません。" };
  const appDeps = { ...deps, billing }; // StudioAppDeps view for the unified application functions
  registerVideoEditRoutes(app, appDeps, handleError); // VED (HIS v10 point 9): entity + render lifecycle routes
  registerVedFontRoutes(app, appDeps, handleError); // VED (HIS arch B): owned declared-font acquisition/bytes/refs
  registerVedSoundFavoritesRoutes(app, handleError); // VED (issue #5 parity): account-scoped sound favorite/unfavorite/list/clear
  app.addHook("onReady", async () => {
    await assertVedIncrementalSchemaReady(db);
    startStudioRunner({ billing, mediaProbe: deps.mediaProbe });
  });

  // Catalog: server-authoritative models/node types. Public metadata only.
  // Same application function the MCP get_catalog tool calls (app/workflows.ts)
  // - plan projection + upload policy can never diverge between surfaces.
  app.get("/api/studio/catalog", async (req) => {
    return getCatalogForSurfaces(await getSessionUser(req));
  });

  app.get("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const rows = await db
        .select()
        .from(studioWorkflows)
        .where(eq(studioWorkflows.ownerId, user.id))
        .orderBy(desc(studioWorkflows.updatedAt))
        .limit(100);
      const result = await Promise.all(
        rows.map(async (r) => {
          if (r.entitlementWorkflowId && !(await billing.hasWorkflowPurchase(user.id, r.entitlementWorkflowId)))
            return null;
          const dto = toWorkflowFull(r, saleCap());
          if (!r.copiedFromId) return dto;
          const source = await loadWorkflow(r.copiedFromId);
          const publication = source ? await publishedWorkflow(source) : null;
          const allowed = publication ? canRun(await accessFor(user, publication, billing)) : false;
          return {
            ...dto,
            sourcePublication:
              allowed && publication
                ? {
                    workflowId: publication.id,
                    listingId: publication.marketplaceListingId,
                    hasUpdate: r.importedFingerprint !== publication.marketplaceFingerprint,
                  }
                : null,
          };
        }),
      );
      return { workflows: result.filter(Boolean) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      return await createWorkflow(user, appDeps, req.body ?? {});
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      let workflow = await loadWorkflow(req.params.id);
      if (workflow && workflow.ownerId !== user.id && !isAdminUser(user)) workflow = await publishedWorkflow(workflow);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(user, workflow, billing);
      if (!canView(access)) throw accessError(access); // owner_suspended may view, not run/copy
      if (workflow.ownerId === user.id) workflow.shareId = await ensureShareId(workflow); // owner link gets the short alias
      // Upload-node asset metadata (capability contract v1): upload nodes
      // have no run, so the UI cannot resolve their output kind/url from run
      // DTOs after a reload. Server-side, ACL-scoped resolution only - the
      // SAME rule execution uses (caller's own asset, or the workflow
      // owner's graph-referenced asset), never a client-supplied kind, never
      // a broad asset listing. Signed url only for run-capable viewers:
      // graph-level viewers get kind/mime/size but not the content.
      const graphNodes = (workflow.graph as StudioGraph).nodes ?? [];
      const graphUploadRefs = new Set<string>(
        graphNodes
          .filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string")
          .map((n) => n.data.assetId as string),
      );
      // ANN: upload-node version assets resolve through the same uploadAssets
      // map so version strips survive reload (and shared viewers) too.
      for (const n of graphNodes) {
        const vs = (n.data as { assetVersionIds?: unknown } | undefined)?.assetVersionIds;
        if (Array.isArray(vs)) for (const v of vs) if (typeof v === "string" && v) graphUploadRefs.add(v);
      }

      // Canonical capability references ({$asset:id} in node.data.parameters.capabilityInputs) can name an asset with no
      // upload node or run in this graph. Their ids join graphUploadRefs and then pass the SAME unchanged filters as every
      // other id below (ownership, stale/expiry, generated currency, owner-graph rule, signed URL only for run-capable viewers).
      // Limits (NEW to this GET, not inherited from the parser): at most 500 canonical asset ids are ADDED and at most 500
      // distinct $result refs are resolved per request. Existing upload-node refs are unchanged and unbounded as before.
      // Execution separately rejects a graph over its own 500 unique-asset guard. Overflow is reported in
      // capabilityRefs.assetsTruncated / resultsTruncated: an id or $result ref with no entry is NOT resolved.
      // A node whose stored inputs fail the bounded parser resolves nothing and is counted in capabilityRefs.invalidNodes.
      let capabilityRefsInvalidNodes = 0,
        capabilityAssetsTruncated = false,
        capabilityResultsTruncated = false,
        capabilityAssetsAdded = 0;
      const resultRefs = new Map<string, { runId: string; name: string; index: number }>();
      for (const n of graphNodes) {
        let ids: string[];
        try {
          const inspected = inspectStoredCapabilityInputs(
            (n.data as { parameters?: { capabilityInputs?: unknown } } | undefined)?.parameters?.capabilityInputs,
          );
          ids = inspected.assetIds;
          for (const ref of inspected.resultRefs) {
            const key = `${ref.runId}:${ref.name}:${ref.index}`;
            if (resultRefs.has(key)) continue;
            if (resultRefs.size >= 500) {
              capabilityResultsTruncated = true;
              continue;
            }

            resultRefs.set(key, ref);
          }
        } catch {
          capabilityRefsInvalidNodes++;
          continue;
        }

        for (const id of ids) {
          if (graphUploadRefs.has(id)) continue;
          if (capabilityAssetsAdded >= 500) {
            capabilityAssetsTruncated = true;
            continue;
          }

          graphUploadRefs.add(id);
          capabilityAssetsAdded++;
        }
      }

      const uploadAssets: Record<
        string,
        {
          capabilityAsset?: ReturnType<typeof publicCapabilityAsset>;
          id: string;
          kind: string;
          name: string;
          mimeType: string;
          sizeBytes: number;
          mediaMetadata?: unknown;
          url?: string;
        }
      > = {};
      // VAL eviction explicit missing-media DTO: graph-referenced ids with no
      // asset row (evicted over-limit) are reported so the editor marks those
      // nodes explicitly instead of rendering blank media. Stale/expired rows
      // keep their existing filters above; this list is absence only.
      let missingAssets: string[] = [];
      if (graphUploadRefs.size) {
        const rows = await db
          .select()
          .from(studioAssets)
          .where(inArray(studioAssets.id, [...graphUploadRefs]));
        const rowIds = new Set(rows.map((a) => a.id));
        missingAssets = [...graphUploadRefs].filter((id) => !rowIds.has(id)).sort();
        const currentByOwner = new Map<string, Set<string>>();
        for (const owner of new Set(rows.filter((a) => a.source === "generated").map((a) => a.userId)))
          currentByOwner.set(
            owner,
            await currentGeneratedReferences(
              db,
              owner,
              rows.filter((a) => a.userId === owner && a.source === "generated"),
              workflow.id,
              isAdminUser(user),
            ),
          );
        for (const a of rows) {
          if (
            a.stale ||
            (a.expiresAt && a.expiresAt.getTime() <= Date.now()) ||
            (a.source === "generated" && !currentByOwner.get(a.userId)?.has(a.id))
          )
            continue;
          if (a.userId !== user.id && !(a.userId === workflow.ownerId && graphUploadRefs.has(a.id))) continue;
          uploadAssets[a.id] = {
            id: a.id,
            kind: a.kind,
            name: a.fileName,
            mimeType: a.contentType,
            sizeBytes: a.sizeBytes,
            mediaMetadata: assetMediaMetadata(a),
            capabilityAsset: publicCapabilityAsset(a),
            ...(canRun(access)
              ? {
                  url: previewUrlFor(a, await signedGetUrl(a.objectKey, 3600)),
                  mediaUrl: `/api/studio/media/${a.objectKey}?workflow=${workflow.id}`,
                }
              : {}),
          };
        }
      }

      // Typed $result preview descriptors: the same authorized/current resolver as execution (workflow + caller scope,
      // succeeded, not invalidated, current for its node, producer matches the stored run), returning only the public
      // projection. A ref that does not resolve is reported "unresolved" with no reason detail, never guessed.
      const capabilityResults: Record<
        string,
        { status: "ok"; preview: PublicCapabilityResultPreview } | { status: "unresolved" }
      > = {};
      if (resultRefs.size) {
        const graph = workflow.graph as StudioGraph;
        const runCache = new Map<string, typeof studioNodeRuns.$inferSelect | null>();
        const loadRun = async (id: string) => {
          if (!runCache.has(id)) {
            const [row] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, id)).limit(1);
            runCache.set(id, row ?? null);
          }

          return runCache.get(id) ?? null;
        };
        for (const [key, ref] of resultRefs) {
          try {
            const preview = await resolveSelectedCapabilityPreview(
              ref,
              { workflowId: workflow.id, userId: user.id },
              {
                run: loadRun as any,
                current: (run: any) =>
                  runCurrentForNode(
                    graph,
                    graph.nodes.find((n) => n.id === run.nodeId),
                    run,
                  ),
              },
            );
            capabilityResults[key] = { status: "ok", preview };
          } catch {
            capabilityResults[key] = { status: "unresolved" };
          }
        }
      }

      // usageReward is internal creator policy: exposed to the owner (and admins) only,
      // never through toWorkflowFull (which purchasers and grantees also receive).
      const ownerFields =
        workflow.ownerId === user.id || isAdminUser(user) ? { usageReward: workflow.usageReward ?? false } : {};
      return {
        workflow: { ...toWorkflowFull(workflow, saleCap()), ...ownerFields },
        uploadAssets,
        ...(missingAssets.length ? { missingAssets } : {}),
        ...(Object.keys(capabilityResults).length ? { capabilityResults } : {}),
        ...(capabilityAssetsTruncated || capabilityResultsTruncated || capabilityRefsInvalidNodes
          ? {
              capabilityRefs: {
                assetsTruncated: capabilityAssetsTruncated,
                resultsTruncated: capabilityResultsTruncated,
                invalidNodes: capabilityRefsInvalidNodes,
                limits: { assetsAdded: 500, results: 500 },
              },
            }
          : {}),
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // VED unification (HIS v6 directive): these four endpoints previously
  // duplicated the app/workflows.ts bodies; ALL workflow mutations now go
  // through the single application functions so VED fencing, snapshot,
  // inventory and copy semantics can never diverge between HTTP surfaces.
  app.put("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      return await saveWorkflow(await requireUser(req), appDeps, req.params.id, (req.body ?? {}) as any);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  // Dashboard rename (HIS v11 area 1 regression): the v6 consolidation
  // dropped this endpoint; restored through the SAME application function
  // so rename semantics (version bump, conflict behavior) cannot diverge.
  app.patch("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      return await renameWorkflow(await requireUser(req), appDeps, req.params.id, (req.body ?? {}) as any);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      return await deleteWorkflow(await requireUser(req), appDeps, req.params.id, req.log);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/workflows/:id/copy", async (req: any, reply) => {
    try {
      return await copyWorkflow(await requireUser(req), appDeps, req.params.id, req.log, {
        reuseExisting: (req.body as { reuseExisting?: unknown } | undefined)?.reuseExisting === true,
      });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/workflows/:id/publish", async (req: any, reply) => {
    try {
      return await publishWorkflow(await requireUser(req), appDeps, req.params.id, (req.body ?? {}) as any, req.log);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/marketplace", async (_req: any, reply) => {
    try {
      const rows = await db
        .select()
        .from(studioWorkflows)
        .where(and(eq(studioWorkflows.visibility, "public"), eq(studioWorkflows.status, "active")))
        .orderBy(desc(studioWorkflows.publishedAt))
        .limit(50);
      const published = await Promise.all(rows.map(publishedWorkflow));
      return {
        workflows: published
          .filter((r): r is NonNullable<typeof r> => !!r)
          .map((r) => toWorkflowRestricted(r, saleCap())),
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Shared link view. Restricted responses carry metadata only: never graph,
  // prompts, asset URLs or outputs (the blur is client-side; content stays here).
  // CVS #83: public locked-view DTO. The restricted metadata PLUS the
  // publication graph and a media manifest pointing at the public proxy.
  // Editor-facing fields only (labels, prompts, parameters, asset ids) - no
  // provider internals, run payloads or quote data.
  const toWorkflowPublic = async (workflow: WorkflowRow, shareKey: string) => {
    const graph = (workflow.graph as StudioGraph) ?? { nodes: [], edges: [] };
    let refIds: string[] = [];
    try {
      refIds = [...graphAssetIds(graph), ...vedSnapshotAssetIds((workflow as { videoEdits?: unknown }).videoEdits)];
    } catch {
      refIds = [];
    }

    const rows = refIds.length
      ? await db
          .select({
            id: studioAssets.id,
            kind: studioAssets.kind,
            objectKey: studioAssets.objectKey,
            userId: studioAssets.userId,
          })
          .from(studioAssets)
          .where(inArray(studioAssets.id, refIds))
      : [];
    const assets = rows
      .filter((a) => a.userId === workflow.ownerId)
      .map((a) => ({ id: a.id, kind: a.kind, url: `/api/studio/shared/${shareKey}/media/${a.objectKey}` }));
    return { ...toWorkflowRestricted(workflow, saleCap()), graph, assets };
  };

  // CVS #83: shell nav config. The Explore tab is hidden unless an admin
  // explicitly enables it (studio_admin_settings key nav_explore_enabled).
  app.get("/api/studio/nav-config", async (req: any, reply) => {
    try {
      await requireUser(req);
      const rows = await db.execute(sql`SELECT value_int FROM studio_admin_settings WHERE key='nav_explore_enabled'`);
      return { exploreEnabled: Number(rows[0]?.value_int ?? 0) === 1 };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get("/api/studio/shared/:id", async (req: any, reply) => {
    try {
      const session = await getSessionUser(req);
      let workflow = await loadWorkflow(req.params.id);
      if (workflow && workflow.ownerId !== session?.id) workflow = await publishedWorkflow(workflow);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(session, workflow, billing);
      if (access === "none") throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== session?.id) {
        // ACC (user 2026-11-07): prospective aggregate view count. Fire-and-forget;
        // a counting failure never blocks the page, and viewer identity stays internal.
        void db
          .insert(studioWorkflowViews)
          .values({
            workflowId: workflow.id,
            viewerId: session?.id ?? null,
            viewerIp: String(req.ip ?? "").slice(0, 100),
          })
          .catch((e: unknown) => req.log.warn({ err: e }, "workflow view count write failed"));
      }

      if (canRun(access)) {
        // CVS #83: opening a shared link lands the viewer in their own copy.
        // existingCopyId lets the client reuse an earlier copy instead of
        // duplicating on every revisit.
        let existingCopyId: string | null = null;
        if (session && workflow.ownerId !== session.id) {
          const copies = await db.execute(
            sql`SELECT id FROM studio_workflows WHERE owner_id=${session.id} AND copied_from_id=${workflow.id}::uuid AND status='active' ORDER BY created_at LIMIT 1`,
          );
          existingCopyId = copies[0] ? String(copies[0].id) : null;
        }

        return { workflow: toWorkflowFull(workflow, saleCap()), access: "granted", canCopy: !!session, existingCopyId };
      }

      // CVS #83: the locked shared view renders the REAL publication canvas
      // under a frontend-only blur, so the response now carries the publication
      // graph plus a media manifest whose URLs stream through the public proxy
      // (each key re-validated against the publication there). Editor-facing
      // fields only - no provider internals, run payloads or quote data.
      return { workflow: await toWorkflowPublic(workflow, String(req.params.id)), access, canCopy: false };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Anyone can report a public workflow; rate-limited per IP. Reports never
  // grant content access.
  app.post("/api/studio/shared/:id/report", async (req: any, reply) => {
    try {
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow || workflow.visibility !== "public" || workflow.status !== "active")
        throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (!reportLimit(String(req.ip ?? "unknown")))
        throw new StudioError(429, "rate_limited", "通報の送信が多すぎます。しばらく待ってからお試しください。");
      const body = (req.body ?? {}) as { reason?: unknown };
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 2000)
        throw new StudioError(400, "invalid_request", "通報理由を2000文字以内で入力してください。");
      const session = await getSessionUser(req);
      const [report] = await db
        .insert(studioReports)
        .values({
          workflowId: workflow.id,
          reporterUserId: session?.id ?? null,
          reporterIp: String(req.ip ?? "").slice(0, 100),
          reason,
        })
        .returning();
      return reply.code(201).send({ report: { id: report.id, status: "received" } });
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Pre-run estimate. providerCredits come from the SERVER catalog only, never
  // from the request body. Models without a verified price fail closed.
  app.post("/api/studio/workflows/:id/nodes/:nodeId/quote", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      await requireRunAccess(user, workflow, billing);
      let graph = workflow.graph as StudioGraph;
      let node = graph.nodes.find((n) => n.id === String(req.params.nodeId));
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      const action = await prepareResultAction(user, workflow, node, (req.body as any)?.resultAction);
      if (action) {
        node = action.node;
        graph = action.graph;
      }

      if (!nodeTypeDef(node.data.kind)?.executable)
        throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
      const normNode = normalizeNode(node); // shared defaults: estimate, binding hash and run payload agree
      const model = normNode.data.modelId
        ? studioModel(normNode.data.modelId)
        : normNode.data.kind === "preview"
          ? (studioModel("local/ffmpeg-compose") ?? null)
          : null;
      if (model) await requireModelEnabled(model.id, user.id);
      if (!model || model.kind !== normNode.data.kind)
        throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
      if (!model.executable)
        throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
      const freeQuote = await quoteFreeProviderAction(user, workflow, normNode, graph);
      if (freeQuote) return freeQuote;
      // Registry video models (all of them, not just Seedance): validate +
      // bind the quote context so the estimate, binding hash and run payload
      // agree on the same verified inputs.
      const capabilityContext = await validateCapabilityQuoteInput(user, workflow, normNode, graph);
      const videoContext =
        !capabilityContext && normNode.data.kind === "video" && videoModelDef(normNode.data.modelId ?? "")
          ? await validateVideoQuoteInput(user, workflow, normNode, graph)
          : undefined;
      const operationContext =
        !capabilityContext && isOperationModel(normNode.data.modelId ?? "")
          ? await validateOperationQuoteInput(user, workflow, normNode, graph)
          : undefined;
      if (!capabilityContext && normNode.data.kind === "bgm")
        await validateSunoQuoteInput(user, workflow, normNode, graph);
      // Image registry models only: operation models with kind "image" (Topaz)
      // own their parameters (upscaleFactor) and validate via
      // validateOperationQuoteInput above - same precedence as the hash/run sites.
      const imageContext =
        !capabilityContext && normNode.data.kind === "image" && !isOperationModel(normNode.data.modelId ?? "")
          ? await validateImageQuoteInput(user, workflow, normNode, graph)
          : undefined;
      // LLM: same registry validation the run path applies (validateLlmParameters)
      // so quote and run never disagree about what was requested.
      if (normNode.data.kind === "llm") {
        try {
          validateLlmParameters(normNode.data.modelId ?? "", normNode.data.parameters ?? {});
        } catch (e) {
          throw new StudioError(400, "invalid_parameters", String((e as Error)?.message ?? e));
        }
      }

      if (normNode.data.kind !== "preview") await validateQuoteInputs(user, workflow, normNode, graph);
      const mentionIdentity = await resolveMentionQuote(user, workflow, normNode, graph);
      // TXT: one shared effective prompt for every kind (connected text replaces
      // the saved prompt) so the estimate and the binding hash price exactly what
      // the run will send; preview keeps its ticketless prompt-free path.
      const effectivePrompt =
        mentionIdentity?.compiledPrompt ??
        (normNode.data.kind === "preview"
          ? (normNode.data.prompt ?? "").trim()
          : await quoteEffectivePrompt(user, workflow, normNode, graph));
      const nativeEstimateContext = videoContext?.estimateContext ?? operationContext ?? imageContext?.estimateContext;
      const estimateContext = capabilityContext?.estimateContext
        ? { ...nativeEstimateContext, ...capabilityContext.estimateContext }
        : nativeEstimateContext;
      const estimate = qualifiedQuoteEstimate(
        model,
        model.estimateProviderCredits?.(normNode.data.parameters ?? {}, effectivePrompt, estimateContext),
      );
      if (!estimate)
        throw new StudioError(
          400,
          "estimate_unavailable",
          "このモデルの料金確認方法を検証できません。対応済みの精算方法が必要です。",
        );
      if (model.execution === "local-compose") {
        validateContainedComposeParameters(normNode);
        // Free local composition (payments ruling 2026-11-04): no quote, no
        // ticket, no charge - bypass quoteGeneration/authorize/settle entirely.
        if (!deps.mediaProbe || !composeEnabled() || !containedComposeConfigured())
          throw new StudioError(
            503,
            "compose_unavailable",
            "合成機能は現在利用できません。しばらくしてから再度お試しください。",
          );
        if (await composeAdmissionBlocked())
          throw new StudioError(
            503,
            "compose_recovering",
            "合成機能は一時的に停止しています。復旧まで今しばらくお待ちください。",
          ); // honest busy: never queue-forever
        return {
          quote: null,
          estimate: {
            providerCredits: 0,
            exact: true,
            source: publicEstimate(estimate).source,
            basis: publicEstimate(estimate).basis ?? null,
          },
        };
      }

      if (!studioRunsEnabled())
        throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
      // Saved-PM gate (user original: generation is not possible without a valid payment
      // method set). Applies to ALL billed generation - even exact-cost runs can go
      // negative via concurrent-run exposure, and recovery needs a PM. Presence check
      // only - NOT a chargeability guarantee (auth/decline can still occur at charge
      // time; recovery handles that honestly). Free preview/local-compose is exempt.
      const savedPm = await findSavedPaymentMethod(user.id);
      if (!savedPm)
        throw new StudioError(
          402,
          "payment_method_required",
          "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。",
        );
      const { quote } = await billing.quoteGeneration({
        userId: user.id,
        workflowId: workflow.id,
        nodeId: normNode.id,
        modelId: model.id,
        // exact=false (unknown cost): the quote stores ZERO credits. A computed number is
        // never issued or displayed for unknown cost (user-settled rule: cost is either
        // known exactly or unknown - no guessed middle estimate). Settle charges ACTUAL usage.
        providerCredits: estimate.exact ? estimate.providerCredits : 0,
        parametersHash: quoteBindingHash(
          workflow,
          normNode,
          effectivePrompt,
          mentionIdentity,
          capabilityContext?.identity ?? videoContext?.identity ?? operationContext?.identity ?? imageContext?.identity,
        ),
        allowZeroEstimate: !estimate.exact,
      });
      const countKey = imageModelDef(model.id)?.numImages?.key ?? "num_images";
      const requestedImages =
        normNode.data.kind === "image"
          ? Number(
              capabilityContext?.estimateContext?.capabilityInput?.[countKey] ??
                normNode.data.parameters?.numImages ??
                imageModelDef(model.id)?.numImages?.default ??
                1,
            )
          : 0;
      const allowance = await quoteImageAllowance(user.id, model.id, requestedImages);
      return {
        quote: publicQuote(quote),
        ...(allowance ? { allowance } : {}),
        estimate: {
          providerCredits: estimate.exact ? estimate.providerCredits : 0,
          exact: estimate.exact,
          source: publicEstimate(estimate).source,
          basis: publicEstimate(estimate).basis ?? null,
        },
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/workflows/:id/nodes/:nodeId/run", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      await requireRunAccess(user, workflow, billing);
      let graph = workflow.graph as StudioGraph;
      let node = graph.nodes.find((n) => n.id === String(req.params.nodeId));
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      const action = await prepareResultAction(user, workflow, node, (req.body as any)?.resultAction);
      if (action) {
        node = action.node;
        graph = action.graph;
      }

      const body = (req.body ?? {}) as { quoteId?: unknown; idempotencyKey?: unknown };
      const isPreview = node.data.kind === "preview"; // ticketless 0-credit path: no quoteId
      const isFreeProviderAction = !!nodeFreeProviderPolicy(normalizeNode(node));
      if (!isPreview && !isFreeProviderAction && (typeof body.quoteId !== "string" || !body.quoteId))
        throw new StudioError(400, "invalid_request", "quoteId が必要です。");
      if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 200)
        throw new StudioError(400, "invalid_request", "idempotencyKey が必要です。");
      if (!isPreview && !isFreeProviderAction) {
        // Re-enforce the saved-PM requirement at actual start: the quote-time check can
        // go stale (card removed within the 15-minute quote TTL). Free preview exempt.
        const savedPm = await findSavedPaymentMethod(user.id);
        if (!savedPm)
          throw new StudioError(
            402,
            "payment_method_required",
            "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。",
          );
      }

      const run = await startNodeRun(
        { billing },
        {
          user,
          workflow,
          graph,
          node,
          quoteId: isPreview || isFreeProviderAction ? null : String(body.quoteId),
          idempotencyKey: body.idempotencyKey,
          ...(action ? { resultAction: { currency: action.currency, source: action.source } } : {}),
        },
      );
      return { run: await runDto(run, user, billing) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get("/api/studio/runs/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id)))
        throw new StudioError(404, "not_found", "実行が見つかりません。");
      const [run] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, req.params.id)).limit(1);
      if (!run) throw new StudioError(404, "not_found", "実行が見つかりません。");
      if (run.userId !== user.id && !isAdminUser(user))
        throw new StudioError(404, "not_found", "実行が見つかりません。");
      return { run: await runDto(run, user, billing) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Proposed addition (editor needs past outputs on canvas load): latest run per node.
  app.get("/api/studio/workflows/:id/runs", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await requireRunAccess(user, workflow, billing);
      const scoped = access === "admin";
      const rows = await db
        .select()
        .from(studioNodeRuns)
        .where(
          scoped
            ? eq(studioNodeRuns.workflowId, workflow.id)
            : and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.userId, user.id)),
        )
        .orderBy(desc(studioNodeRuns.createdAt))
        .limit(500);
      // Restore the latest eligible same-kind run as history, even after edits.
      // runDto independently marks semantic mismatch/invalidation stale; execution
      // input resolvers still require current currency. Never restore across a
      // removed node or a reused node id whose kind has changed (notably upload).
      const graph = workflow.graph as StudioGraph;
      const nodesById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
      const latestByNode = new Map<string, (typeof rows)[number]>();
      for (const run of rows) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
      const runs = [];
      for (const run of latestByNode.values()) {
        const node = nodesById.get(run.nodeId);
        if (!node || node.data.kind !== run.nodeType) continue;
        const current = runCurrentForNode(graph, node, run);
        // SAV (user 2026-11-08, phonemsg-01M6ZBN3PRVWJEJ8V7B6724FD2): a model change must NOT
        // detach the node's existing media after refresh. Succeeded runs stay listed even when
        // the current config no longer matches; runDto marks them stale, and execution input
        // resolvers still require current currency - this restore is display/history only.
        // Execution visibility is independent of output currency. An edit must
        // not hide an accepted job on refresh; stale output guards remain below.
        const activeAttempt = ["queued", "running", "recovery_required"].includes(run.status);
        if (!current && run.status !== "succeeded" && !activeAttempt) continue;
        const dto = await runDto(run, user, billing, !current);
        if (!current && !activeAttempt && !(dto.output as any)?.text && !(dto.output as any)?.assets?.length) continue;
        runs.push(dto);
      }

      // HIS: a user-pinned history run must survive reload even when it is not
      // the node's latest, so the editor can restore the pinned output. Same
      // kind/output guards; runDto marks non-current pins stale on its own.
      const pinnedIds = new Set<string>();
      for (const n of graph.nodes ?? []) {
        const s = (n.data as { selectedRunId?: unknown } | undefined)?.selectedRunId;
        if (typeof s === "string" && s) pinnedIds.add(s);
      }

      for (const run of rows) {
        if (!pinnedIds.has(run.id)) continue;
        if (latestByNode.get(run.nodeId)?.id === run.id) continue;
        const node = nodesById.get(run.nodeId);
        if (!node || node.data.kind !== run.nodeType || run.status !== "succeeded") continue;
        const dto = await runDto(run, user, billing, false);
        if (!(dto.output as any)?.text && !(dto.output as any)?.assets?.length) continue;
        runs.push(dto);
      }

      return { runs };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/uploads", async (req: any, reply) => {
    // Reservation lives until ALL handler work (read, probe, store, db) has finished, not until the response/socket
    // closes: a client abort does not stop in-flight work that still holds the buffer.
    let reservation: UploadReservation | null = null;
    let uploadCleanup: (() => void) | null = null;
    try {
      // The entrypoint verifies Bearer with the same MCP verifier and attaches
      // its principal. Never fall back to an ambient cookie for a Bearer request.
      const bearerRequested = /^Bearer\s+/i.test(String(req.headers.authorization ?? "").trim());
      let user: SessionUser;
      if (bearerRequested) {
        if (!req.mcpBearerUser?.id) throw new StudioError(401, "unauthorized", "ログインが必要です。");
        user = await requireStudioPrincipal(req.mcpBearerUser.id);
        // The entrypoint's cookie preHandler is skipped for a verified Bearer.
        // Preserve its survey/subscription gates before reading upload bytes.
        await requireSurvey(user.id);
        await requireAppSubscription(billing, user.id);
      } else {
        user = await requireUser(req);
      }

      await requireNotSuspended(user.id);
      // Uploaded/copied media follow generated media retention (owner Nov 5):
      // free/credit-only 30 days, active subscription within its storage quota.
      if (process.env.STUDIO_UPLOADS_ENABLED !== "1")
        throw new StudioError(503, "uploads_disabled", "アップロード機能は現在準備中です。");
      if (!uploadLimit(user.id))
        throw new StudioError(429, "rate_limited", "アップロードが多すぎます。しばらく待ってからお試しください。");
      // Reserve in-flight memory before the body is read: toBuffer holds the whole file (up to 100 MB).
      const declaredLen = Number(req.headers["content-length"]);
      reservation = reserveUpload(user.id, Number.isFinite(declaredLen) && declaredLen > 0 ? declaredLen : undefined);
      if (!reservation)
        throw new StudioError(
          429,
          "upload_busy",
          "他のアップロードを処理中です。少し待ってからもう一度お試しください。",
        );
      // Slow-body bound: an idle socket (60 s without bytes) or a total 15 min upload is destroyed, which only fails the read; the reservation is released in the handler finally, after in-flight work ends.
      const sock = req.raw.socket as import("node:net").Socket | undefined;
      const hardStop = setTimeout(() => req.raw.destroy(), 15 * 60_000);
      const onIdle = () => req.raw.destroy();
      sock?.setTimeout(60_000);
      sock?.once("timeout", onIdle);
      uploadCleanup = () => {
        clearTimeout(hardStop);
        sock?.off("timeout", onIdle);
        sock?.setTimeout(0);
      };
      // The header is only a hint: cap the actual file stream at what was reserved, so a lying content-length
      // cannot buffer more than the budget accounted for (multipart overhead only makes the header larger).
      const file = await req.file({ limits: { fileSize: reservation.bytes } });
      if (!file) throw new StudioError(400, "invalid_request", "ファイルが必要です。");
      // FIL (user 2026-11-08): explicit owning-workflow context for the Files
      // panel. Optional; validated against the caller's own ACTIVE workflows.
      const wfField = (file.fields as any)?.workflowId;
      const wfFieldValue = Array.isArray(wfField) ? wfField[0]?.value : wfField?.value;
      let uploadedViaWorkflowId: string | null = null;
      if (wfFieldValue !== undefined && wfFieldValue !== null && wfFieldValue !== "") {
        if (
          typeof wfFieldValue !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wfFieldValue)
        )
          throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
        const [wf] = await db
          .select({ id: studioWorkflows.id })
          .from(studioWorkflows)
          .where(
            and(
              eq(studioWorkflows.id, wfFieldValue),
              eq(studioWorkflows.ownerId, user.id),
              eq(studioWorkflows.status, "active"),
            ),
          )
          .limit(1);
        if (!wf) throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
        uploadedViaWorkflowId = wf.id;
      }

      const declaredMime = String(file.mimetype ?? "").split(";")[0];
      // .mid/.midi sent as application/octet-stream is accepted only after the contained verifier proves SMF bytes (see below);
      // the declared type alone is never identity, and no other octet-stream upload is admitted.
      const fileExt = String(file.filename ?? "")
        .toLowerCase()
        .match(/\.([a-z0-9]+)$/)?.[1];
      const midiFallback =
        !UPLOAD_TYPES[declaredMime] &&
        declaredMime === "application/octet-stream" &&
        (fileExt === "mid" || fileExt === "midi");
      const kind = midiFallback ? "midi" : UPLOAD_TYPES[declaredMime];
      if (!kind)
        throw new StudioError(
          400,
          "unsupported_type",
          "対応するファイル形式は画像（PNG/JPEG/WebP/GIF/SVG/HEIC/AVIF）・動画（MP4/MOV/MKV/WebM）・音声（MP3/WAV/M4A/AAC/OGG/FLAC）・ドキュメント（PDF/Word/Excel/PowerPoint/Keynote/Pages/Numbers/テキスト/Markdown）・MIDI（.mid）です。",
        );
      let bytes: Buffer;
      try {
        bytes = await file.toBuffer();
      } catch (e: any) {
        if (e?.code === "FST_REQ_FILE_TOO_LARGE" || file.file?.truncated)
          throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています。");
        throw e;
      }

      if (file.file?.truncated) throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています。");
      if (!bytes.length) throw new StudioError(400, "invalid_request", "空のファイルはアップロードできません。");
      if (
        bytes.length >
        (uploadMaxBytes(CANONICAL_UPLOAD_TYPE[declaredMime] ?? canonicalMime(declaredMime)) ??
          UPLOAD_KIND_MAX_BYTES[kind])
      )
        throw new StudioError(
          400,
          "file_too_large",
          "ファイルサイズが上限を超えています（画像30MB・音声15MB・動画200MB・ドキュメント100MB）。",
        );
      if (midiFallback ? !documentMagicOk("audio/midi", bytes) : !matchesMagicBytes(bytes, declaredMime))
        throw new StudioError(400, "unsupported_type", "ファイル内容が宣言された形式と一致しません。");
      const mimeType = midiFallback
        ? "audio/midi"
        : (CANONICAL_UPLOAD_TYPE[declaredMime] ?? canonicalMime(declaredMime));
      const uploadPlan = await billing.getPlanState(user.id);
      const uploadExpiresAt = uploadPlan?.planKey ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await withStorageQuota(billing, user.id, bytes.length, async () => undefined);
      // Documents never enter the contained ffprobe pipeline: identity is the
      // direct sha256 of the admitted bytes (magic-checked above); media
      // metadata stays null and assetMediaMetadata honestly reports null.
      // Documents: every type with a contained verifier hint (all but txt/md) is probed. A rejected verdict
      // (content does not match the declared type) is refused; an unavailable verdict keeps the upload
      // with no metadata, i.e. identity and page count unknown. txt/md are admitted, not trusted.
      let docProbe: Awaited<ReturnType<typeof inspectAssetBytes>> | null = null;
      if (kind === "document" && documentProbeHint(mimeType) && deps.mediaProbe) {
        docProbe = await inspectAssetBytes(bytes, mimeType, "document", deps.mediaProbe);
        if (docProbe.status === "rejected")
          throw new StudioError(
            400,
            "media_probe_rejected",
            "ファイルの内容を検証できませんでした。形式が正しいか確認してください。",
          );
      }

      // midi: the contained verifier takes no format hint. Rejected = 400. Unavailable = stored with no fact (not dispatchable).
      // Verified with unknown identity (format null) is stored as such and is not provider-eligible.
      let midiProbe: Awaited<ReturnType<typeof inspectAssetBytes>> | null = null;
      if (kind === "midi" && deps.mediaProbe) {
        midiProbe = await inspectAssetBytes(bytes, mimeType, "midi", deps.mediaProbe);
        if (midiProbe.status === "rejected")
          throw new StudioError(
            400,
            "media_probe_rejected",
            "ファイルの内容を検証できませんでした。形式が正しいか確認してください。",
          );
      }

      if (midiFallback && !(midiProbe?.status === "verified" && (midiProbe as any).identity?.format === "smf"))
        throw new StudioError(400, "unsupported_type", "MIDIファイルとして検証できませんでした。");
      const mediaMetadata =
        kind === "document" || kind === "midi"
          ? kind === "midi"
            ? midiProbe?.status === "verified"
              ? midiProbe
              : null
            : docProbe?.status === "verified"
              ? docProbe
              : null
          : await inspectAssetBytes(bytes, mimeType, kind as MediaKind, deps.mediaProbe);
      if (kind !== "document" && kind !== "midi" && mediaMetadata && mediaMetadata.status !== "verified")
        throw new StudioError(
          mediaMetadata.status === "rejected" ? 400 : 503,
          mediaMetadata.status === "rejected" ? "media_probe_rejected" : "media_probe_unavailable",
          "メディアの検証を完了できませんでした。",
        );
      const contentSha256 =
        mediaMetadata?.status === "verified" ? mediaMetadata.sha256 : createHash("sha256").update(bytes).digest("hex");
      const ext = extForMime(mimeType);
      const id = randomUUID();
      const objectKey = `studio-uploads/${user.id}/${id}.${ext}`;
      await putBytes(objectKey, bytes, mimeType);
      let row: typeof studioAssets.$inferSelect;
      try {
        row = await withStorageQuota(billing, user.id, bytes.length, async (tx) => {
          const [inserted] = await tx
            .insert(studioAssets)
            .values({
              workflowId: null,
              runId: null,
              userId: user.id,
              kind,
              source: "upload",
              uploadedViaWorkflowId,
              ...uploadAcquisition(new Date()),
              mediaMetadata,
              contentSha256,
              objectKey,
              fileName: String(file.filename ?? `upload.${ext}`).slice(0, 200),
              contentType: mimeType,
              sizeBytes: bytes.length,
              expiresAt: uploadExpiresAt,
            })
            .returning();
          return inserted;
        });
      } catch (e) {
        const { deleteObject } = await import("./storage.js");
        await deleteObject(objectKey).catch(() => {});
        throw e;
      }

      // Behind-the-scenes normalization (owner request 2026-11-08): containers
      // no model slot consumes (heic/heif/avif/webm/flac) are transcoded by the
      // contained converter into a probe-verified derivative asset linked to the
      // original. The ORIGINAL row above is always kept untouched; a conversion
      // failure never fails the upload.
      let normalization: { status: "ready" | "failed" | "unavailable"; assetId?: string } | undefined;
      const normTarget = NORMALIZATION_TARGETS[mimeType];
      if (normTarget) {
        if (!deps.mediaConverter) normalization = { status: "unavailable" };
        else
          try {
            const conv = await convertMediaBytes(bytes, normTarget.target, deps.mediaConverter);
            if (conv.status !== "converted") normalization = { status: "failed" };
            else {
              const dMeta = await inspectMediaBytes(conv.bytes, kind as MediaKind, deps.mediaProbe);
              if (dMeta.status !== "verified") normalization = { status: "failed" };
              else {
                const dId = randomUUID();
                const dKey = `studio-uploads/${user.id}/${dId}.${normTarget.ext}`;
                await putBytes(dKey, conv.bytes, normTarget.contentType);
                try {
                  const dRow = await withStorageQuota(billing, user.id, conv.bytes.length, async (tx) => {
                    const [inserted] = await tx
                      .insert(studioAssets)
                      .values({
                        workflowId: null,
                        runId: null,
                        userId: user.id,
                        kind,
                        source: "upload",
                        uploadedViaWorkflowId,
                        ...uploadAcquisition(new Date()),
                        normalizedFromAssetId: row.id,
                        mediaMetadata: dMeta,
                        contentSha256: dMeta.sha256,
                        objectKey: dKey,
                        fileName:
                          String(file.filename ?? `upload.${normTarget.ext}`)
                            .replace(/\.[^.]+$/, "")
                            .slice(0, 190) +
                          "." +
                          normTarget.ext,
                        contentType: normTarget.contentType,
                        sizeBytes: conv.bytes.length,
                        expiresAt: uploadExpiresAt,
                      })
                      .returning();
                    return inserted;
                  });
                  normalization = { status: "ready", assetId: dRow.id };
                } catch (e) {
                  const { deleteObject } = await import("./storage.js");
                  await deleteObject(dKey).catch(() => {});
                  throw e;
                }
              }
            }
          } catch {
            normalization = normalization ?? { status: "failed" };
          }
      }

      return {
        asset: {
          capabilityAsset: publicCapabilityAsset(row),
          id: row.id,
          name: row.fileName,
          mimeType: row.contentType,
          sizeBytes: row.sizeBytes,
          kind: row.kind,
          url: previewUrlFor(row, await signedGetUrl(row.objectKey, 7 * 24 * 3600)),
          mediaUrl: `/api/studio/media/${row.objectKey}`,
          expiresAt: row.expiresAt?.toISOString() ?? null,
        },
        ...(normalization ? { normalization } : {}),
      };
    } catch (e) {
      return handleError(reply, e);
    } finally {
      // Client disconnect is not work completion. Retain budget through every
      // awaited read/probe/store/DB/normalization step, then retire both bounds.
      try {
        uploadCleanup?.();
      } finally {
        reservation?.release();
      }
    }
  });

  // Internal operator queue. No object keys or storage credentials are exposed.
  app.get("/api/studio/admin/compose-alerts", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const result: any =
        await db.execute(sql`SELECT q.attempt_id,q.kind,q.created_at,a.run_id,a.sweep_failures,a.sweep_passes,a.sweep_error
        FROM studio_compose_operator_alerts q JOIN studio_compose_object_attempts a ON a.id=q.attempt_id
        WHERE q.resolved_at IS NULL ORDER BY q.created_at ASC LIMIT 100`);
      return { alerts: Array.isArray(result) ? result : (result.rows ?? []) };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Operator moderation (PRD 4/7.2). Admin policy = grounded existing ADMIN_EMAILS rule.
  app.get("/api/studio/admin/reports", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const rows = await db
        .select({
          report: studioReports,
          workflowName: studioWorkflows.name,
          ownerId: studioWorkflows.ownerId,
          workflowStatus: studioWorkflows.status,
          suspendedOwnerId: studioUserSuspensions.userId,
        })
        .from(studioReports)
        .leftJoin(studioWorkflows, eq(studioReports.workflowId, studioWorkflows.id))
        .leftJoin(studioUserSuspensions, eq(studioUserSuspensions.userId, studioWorkflows.ownerId))
        .orderBy(desc(studioReports.createdAt))
        .limit(100);
      return {
        reports: rows.map(({ report, workflowName, ownerId, workflowStatus, suspendedOwnerId }) => ({
          ownerId: ownerId ?? null,
          workflowStatus: workflowStatus ?? null,
          ownerSuspended: ownerId ? Boolean(suspendedOwnerId) : null,
          id: report.id,
          workflowId: report.workflowId,
          workflowName: workflowName ?? null,
          reason: report.reason,
          status: report.status,
          reporterUserId: report.reporterUserId,
          createdAt: report.createdAt.toISOString(),
        })),
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/admin/workflows/:id/unpublish", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const [row] = await db
        .update(studioWorkflows)
        .set({ status: "suspended", updatedAt: new Date() })
        .where(eq(studioWorkflows.id, workflow.id))
        .returning();
      return { workflow: { ...toWorkflowRestricted(row, saleCap()), status: row.status } };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/admin/users/:id/suspend", async (req: any, reply) => {
    try {
      const admin = await requireUser(req);
      requireAdmin(admin);
      const body = (req.body ?? {}) as { reason?: unknown };
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 500)
        throw new StudioError(400, "invalid_request", "停止理由を500文字以内で入力してください。");
      const targetId = String(req.params.id);
      const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
      if (!target) throw new StudioError(404, "not_found", "ユーザーが見つかりません。");
      await db.transaction(async (tx) => {
        // Same user-first lock as save/admission. No workflow lock is taken.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${targetId}))`);
        await tx
          .insert(studioUserSuspensions)
          .values({ userId: targetId, reason, suspendedBy: admin.id })
          .onConflictDoUpdate({ target: studioUserSuspensions.userId, set: { reason, suspendedBy: admin.id } });
      });
      const [suspension] = await db
        .select()
        .from(studioUserSuspensions)
        .where(eq(studioUserSuspensions.userId, targetId))
        .limit(1);
      return {
        suspension: {
          userId: suspension.userId,
          reason: suspension.reason,
          createdAt: suspension.createdAt.toISOString(),
        },
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.log.info("node-studio routes registered (/api/studio)");
}
