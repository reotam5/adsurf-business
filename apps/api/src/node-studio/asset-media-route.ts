// PRV: same-origin proxy for studio media objects. Browsers can play presigned R2 URLs
// directly (<img>/<video>/<audio> need no CORS), but fetch() - used by the audio
// waveform decoder - is blocked because the bucket sends no CORS headers. This route
// streams objects through the API under the SAME content ACL the workflow GET handler
// documents for signed URLs: content only for run-capable viewers - the caller's own
// objects, the workflow owner's graph-referenced assets (via ?workflow=<id>), or
// generated outputs of a workflow the caller can run. Anything else answers 404, like
// the asset download route, so key probing learns nothing.
import type { FastifyInstance } from "fastify";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets } from "../db/node-studio-schema.js";
import { studioStorage } from "./storage.js";
import { accessFor, canRun, canView, isAdminUser, loadWorkflow, requireNotSuspended, requireUser } from "./access.js";
import type { SessionUser } from "./access.js";

const UPLOAD_KEY = /^studio-(uploads|publications)\/([A-Za-z0-9_-]+)\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GENERATED_KEY = /^studio\/([0-9a-fA-F-]{36})\/[0-9a-fA-F-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

async function runCapable(user: SessionUser, billing: any, workflowId: string): Promise<boolean> {
  const wf = await loadWorkflow(workflowId);
  if (!wf) return false;
  const access = await accessFor(user, wf, billing);
  return canView(access) && canRun(access);
}

async function canReadKey(user: SessionUser, billing: any, key: string, viaWorkflowId?: string): Promise<boolean> {
  if (isAdminUser(user)) return true;
  const upload = UPLOAD_KEY.exec(key);
  if (upload) {
    if (upload[2] === user.id) return true;
    if (!viaWorkflowId) return false;
    // Another user's upload/publication object: allowed only when the named workflow
    // references that exact asset in its graph AND the caller may run that workflow.
    const [asset] = await db.select({ id: studioAssets.id }).from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1);
    if (!asset) return false;
    const wf = await loadWorkflow(viaWorkflowId);
    if (!wf) return false;
    const nodes = (((wf.graph as any)?.nodes ?? []) as any[]);
    if (!nodes.some((n) => n?.data?.kind === "upload" && n?.data?.assetId === asset.id)) return false;
    const access = await accessFor(user, wf, billing);
    return canView(access) && canRun(access);
  }
  const generated = GENERATED_KEY.exec(key);
  if (generated) return runCapable(user, billing, generated[1]);
  return false;
}

export function registerAssetMediaRoutes(app: FastifyInstance, billing: any): void {
  app.get("/api/studio/media/*", async (req: any, reply: any) => {
    const user = await requireUser(req);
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
      return reply.code(503).send({ error: { code: "storage_unavailable", message: "ストレージが設定されていません。" } });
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
    if (typeof obj.ContentLength === "number") reply.header("Content-Length", String(obj.ContentLength));
    return reply.send(obj.Body);
  });
}
