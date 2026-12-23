// PRV: same-origin proxy for studio media objects. Browsers can play presigned R2 URLs
// directly (<img>/<video>/<audio> need no CORS), but fetch() - used by the audio
// waveform decoder - is blocked because the bucket sends no CORS headers. This route
// streams objects through the API under the SAME content ACL the workflow GET handler
// documents for signed URLs: content only for run-capable viewers - the caller's own
// objects, the workflow owner's graph-referenced assets (via ?workflow=<id>), or
// exact published graph-referenced generated outputs. Anything else answers 404, like
// the asset download route, so key probing learns nothing.
import type { FastifyInstance } from "fastify";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { isDownloadOnlyMime } from "./media-formats.js";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns } from "../db/node-studio-schema.js";
import { studioStorage } from "./storage.js";
import { accessFor, canRun, canView, isAdminUser, loadWorkflow, requireNotSuspended, requireUser } from "./access.js";
import type { SessionUser, WorkflowRow } from "./access.js";
import { publishedWorkflow } from "./marketplace-publications.js";
import { requireStudioPrincipal } from "./app/context.js";
import { requireSurvey } from "./onboarding-state.js";
import { requireAppSubscription } from "./subscription-access.js";
import {
  graphAssetIds,
  currentGeneratedReferences,
  vedSnapshotAssetIds,
  vedWorkflowAssetIds,
} from "./graph-asset-references.js";

export const UPLOAD_KEY = /^studio-(uploads|publications)\/([A-Za-z0-9_-]+)\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const GENERATED_KEY = /^studio\/([0-9a-fA-F-]{36})\/[0-9a-fA-F-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type MediaKeyAccessLoaders = {
  asset: (key: string) => Promise<typeof studioAssets.$inferSelect | null>;
  workflow: (id: string) => Promise<WorkflowRow | null>;
  publication: (row: WorkflowRow) => Promise<WorkflowRow | null>;
  currentGenerated: (asset: typeof studioAssets.$inferSelect, targetId: string) => Promise<boolean>;
  invalidated: (runId: string) => Promise<boolean>;
  vedRefs: (workflowId: string) => Promise<string[]>;
};

const mediaKeyLoaders: MediaKeyAccessLoaders = {
  asset: async (key) =>
    (await db.select().from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1))[0] ?? null,
  workflow: loadWorkflow,
  publication: publishedWorkflow,
  currentGenerated: async (a, targetId) => (await currentGeneratedReferences(db, a.userId, [a], targetId)).has(a.id),
  invalidated: async (id) => {
    const [r] = await db
      .select({ invalidated: studioNodeRuns.outputInvalidated })
      .from(studioNodeRuns)
      .where(eq(studioNodeRuns.id, id))
      .limit(1);
    return !r || r.invalidated;
  },
  vedRefs: async (id) => vedWorkflowAssetIds(db, id),
};

// Exact-key policy shared by the live proxy and isolated fixture tests. An
// injected loader is server-side only, never selected by a request parameter.
export async function canReadMediaKey(
  user: SessionUser,
  billing: any,
  key: string,
  viaWorkflowId: string | undefined,
  loaders: MediaKeyAccessLoaders,
): Promise<boolean> {
  if (isAdminUser(user)) return true;
  const upload = UPLOAD_KEY.exec(key),
    generated = GENERATED_KEY.exec(key);
  if (!upload && !generated) return false;
  const asset = await loaders.asset(key);
  if (!asset || asset.objectKey !== key || asset.stale || (asset.expiresAt && asset.expiresAt.getTime() <= Date.now()))
    return false;
  // Own upload/history access remains separate from another person's grant.
  if (asset.userId === user.id) {
    if (asset.entitlementWorkflowId && !(await billing.hasWorkflowPurchase(user.id, asset.entitlementWorkflowId)))
      return false;
    if (upload) return upload[2] === user.id;
    if (asset.workflowId !== generated![1]) return false;
    const ownWorkflow = await loaders.workflow(generated![1]);
    if (!ownWorkflow) return false;
    const access = await accessFor(user, ownWorkflow, billing);
    return canView(access) && canRun(access) && (await loaders.currentGenerated(asset, ownWorkflow.id));
  }

  const targetId = viaWorkflowId ?? generated?.[1];
  if (!targetId) return false;
  let workflow = await loaders.workflow(targetId);
  if (!workflow) return false;
  // A non-owner sees only the explicit publication. The mutable seller draft
  // is never a source of an implicit media disclosure grant.
  let published = false;
  if (workflow.ownerId !== user.id) {
    workflow = await loaders.publication(workflow);
    if (!workflow) return false;
    published = true;
  }

  if (asset.userId !== workflow.ownerId) return false;
  let refs: string[];
  try {
    refs = graphAssetIds(workflow.graph as any);
  } catch {
    return false;
  }

  // VED editor documents reference real media too. Non-owner access reads the
  // IMMUTABLE published VED snapshot carried by the ALREADY-AUTHORIZED
  // publication row (HIS v7 blocker 4: the verified listing+workflow pair is
  // passed through; nothing re-reads the listing by workflow id, so a
  // concurrent republish cannot mix an authorized old graph with new VED refs).
  refs = [
    ...refs,
    ...(published
      ? vedSnapshotAssetIds((workflow as { videoEdits?: unknown }).videoEdits)
      : await loaders.vedRefs(workflow.id)),
  ];
  if (!refs.includes(asset.id)) return false;
  const access = await accessFor(user, workflow, billing);
  if (!canView(access) || !canRun(access)) return false;
  if (generated) {
    if (asset.workflowId !== generated[1] || !asset.runId || (await loaders.invalidated(asset.runId))) return false;
    if (!(await loaders.currentGenerated(asset, workflow.id))) return false;
  }

  return true;
}

export async function canReadKey(
  user: SessionUser,
  billing: any,
  key: string,
  viaWorkflowId?: string,
): Promise<boolean> {
  return canReadMediaKey(user, billing, key, viaWorkflowId, mediaKeyLoaders);
}

// CVS #83: public read for media referenced by a PUBLIC shared workflow's
// immutable publication. No session: the shared page renders the real canvas
// under its frontend login blur, so the bytes must load logged out. A key only
// streams when it belongs to an owner asset the publication graph (or VED
// snapshot) references - everything else 404s, same as the authed proxy, so
// key probing learns nothing.
export function registerSharedMediaRoutes(app: FastifyInstance): void {
  app.get("/api/studio/shared/:id/media/*", async (req: any, reply: any) => {
    const workflow = await loadWorkflow(String(req.params.id));
    if (!workflow || workflow.visibility !== "public" || workflow.status !== "active") {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    const publication = await publishedWorkflow(workflow);
    if (!publication) {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    const key = String(req.params?.["*"] ?? "");
    if (!UPLOAD_KEY.test(key) && !GENERATED_KEY.test(key)) {
      return reply.code(400).send({ error: { code: "invalid_request", message: "不正なメディアキーです。" } });
    }

    const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1);
    if (!asset || asset.userId !== publication.ownerId) {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    let refs: string[];
    try {
      refs = [
        ...graphAssetIds((publication.graph as any) ?? { nodes: [], edges: [] }),
        ...vedSnapshotAssetIds((publication as { videoEdits?: unknown }).videoEdits),
      ];
    } catch {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    if (!refs.includes(asset.id)) {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    const st = studioStorage();
    if (!st) {
      return reply
        .code(503)
        .send({ error: { code: "storage_unavailable", message: "ストレージが設定されていません。" } });
    }

    let obj: any;
    try {
      obj = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: key }));
    } catch (err: any) {
      if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
        return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
      }

      throw err;
    }

    reply.header("Cache-Control", "public, max-age=300");
    if (obj.ContentType) reply.header("Content-Type", obj.ContentType);
    reply.header("X-Content-Type-Options", "nosniff");
    if (String(obj.ContentType ?? "").startsWith("image/svg"))
      reply.header("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    if (isDownloadOnlyMime(String(obj.ContentType ?? ""))) {
      reply.header("Content-Disposition", 'attachment; filename="download"');
      reply.header("Content-Security-Policy", "sandbox; default-src 'none'");
    }

    if (typeof obj.ContentLength === "number") reply.header("Content-Length", String(obj.ContentLength));
    return reply.send(obj.Body);
  });
}

export function registerAssetMediaRoutes(app: FastifyInstance, billing: any): void {
  app.get("/api/studio/media/*", async (req: any, reply: any) => {
    // The entrypoint alone verifies Bearer and attaches this principal.
    // A Bearer request must never borrow an ambient cookie's identity.
    const bearerRequested = /^Bearer\s+/i.test(String(req.headers.authorization ?? "").trim());
    let user: SessionUser;
    if (bearerRequested) {
      if (!req.mcpBearerUser?.id) {
        return reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
      }

      user = await requireStudioPrincipal(req.mcpBearerUser.id);
      await requireSurvey(user.id);
      await requireAppSubscription(billing, user.id);
    } else {
      user = await requireUser(req);
    }

    await requireNotSuspended(user.id);
    const key = String(req.params?.["*"] ?? "");
    if (!UPLOAD_KEY.test(key) && !GENERATED_KEY.test(key)) {
      return reply.code(400).send({ error: { code: "invalid_request", message: "不正なメディアキーです。" } });
    }

    const viaWorkflowId = typeof req.query?.workflow === "string" ? req.query.workflow : undefined;
    if (!(await canReadKey(user, billing, key, viaWorkflowId))) {
      return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
    }

    const st = studioStorage();
    if (!st) {
      return reply
        .code(503)
        .send({ error: { code: "storage_unavailable", message: "ストレージが設定されていません。" } });
    }

    let obj: any;
    try {
      obj = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: key }));
    } catch (err: any) {
      if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
        return reply.code(404).send({ error: { code: "not_found", message: "メディアが見つかりません。" } });
      }

      throw err;
    }

    reply.header("Cache-Control", "private, max-age=300");
    if (obj.ContentType) reply.header("Content-Type", obj.ContentType);
    // Stored media is data, never a document: no sniffing, and SVG (active
    // content) is sandboxed so direct navigation cannot execute script.
    reply.header("X-Content-Type-Options", "nosniff");
    if (String(obj.ContentType ?? "").startsWith("image/svg"))
      reply.header("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    if (isDownloadOnlyMime(String(obj.ContentType ?? ""))) {
      reply.header("Content-Disposition", 'attachment; filename="download"');
      reply.header("Content-Security-Policy", "sandbox; default-src 'none'");
    }

    if (typeof obj.ContentLength === "number") reply.header("Content-Length", String(obj.ContentLength));
    return reply.send(obj.Body);
  });
}
