import { assertVedIncrementalSchemaReady } from "./node-studio/ved-schema-readiness.js";
import { fenceVedAccountMutation } from "./node-studio/ved-account-deletion-fence.js";
import {
  prepareSpoolRoot,
  checkSpoolSpace,
  createSpoolReserveGuard,
  VED_SPOOL_ADMISSION_BYTES,
  VED_SPOOL_RESERVE_BYTES,
} from "./ved-spool-safety.js";
/**
 * apps/api/src/ved-render-worker.ts
 *
 * VED render worker process (design draft v3 - authored, NOT accepted: the
 * HIS first-source review found v2 not integrable; this revision answers all
 * seven review points. No acceptance is claimed anywhere in this file).
 * Separate process in the studio-api image, run as the compose service
 * `studio-ved-render` (worker/studio-ved-render.compose.yml), gated by
 * STUDIO_VED_RENDER_ENABLED=1. Follows the house worker pattern
 * (apps/api/src/worker.ts): env gate, plain `node dist/...` (no hot reload),
 * SIGTERM/SIGINT drain.
 *
 * Safety model (review points 1-4, 6):
 * - Claim is one UPDATE ... FOR UPDATE SKIP LOCKED inside a tx that RE-CHECKS
 *   the live ACL state (workflow row + node kind from the locked graph + owner
 *   suspension) before leasing; a revoked/deleted input never renders.
 * - Every claim gets a fresh claim_token uuid; heartbeat/settle/publish/
 *   cancel-ack fence on (id, claim_token, lease_expires_at > now()) with
 *   DB-side time - a stale attempt from the SAME process settles nothing.
 * - Publish follows the house storeOutputAsset pattern: a real studioNodeRuns
 *   row (nodeType 'video_edit'), deterministic key
 *   studio/{workflowId}/{runId}/0.{ext} (matches the GENERATED_KEY media
 *   route regex), putBytes BEFORE the tx, RETAIN on unknown commit (cleanup
 *   only when the tx is proven rejected), storage quota via withStorageQuota,
 *   expiresAt from the enqueue-time outputRetention plan marker.
 * - The page NEVER sees storage URLs: it loads the render bundle from this
 *   process's loopback server and fetches media from its per-job token bridge,
 *   which streams bytes from R2 server-side with redirect/size/hash bounds.
 *   The token travels in a header (set via init script), never in URLs, and
 *   the browser context route-blocks every non-loopback request.
 * - Output comes back as a bounded streaming POST to the job server, never a
 *   JSON number array through page.evaluate.
 * - SIGTERM/SIGINT drains: claiming stops, the in-flight job runs to its
 *   settle, browser/server close is awaited, then exit.
 *
 * Concurrency: one job at a time per worker instance (design sec.2).
 */
import "./env.js";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ExportOptions } from "opencut-core/export/index.js";
import { Readable } from "node:stream";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "./db/index.js";
import {
  studioAssets,
  studioNodeRuns,
  studioVedFontContents,
  studioVedObjectAttempts,
  studioVedRenderJobs,
} from "./db/node-studio-schema.js";
import { signedGetUrl, putStream, deleteObject, studioStorage } from "./node-studio/storage.js";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { createWriteStream, createReadStream, fstatSync, statSync, type WriteStream } from "node:fs";
import { unlink, mkdir, readdir, rm, mkdtemp, statfs, stat } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import type { Socket } from "node:net";
import { withStorageQuota } from "./node-studio/execution.js";
import {
  fencedVedRenderAuthorization,
  lockVedRenderEntitlement,
  vedRenderBoundViolation,
  vedSnapshotAssetIdsOf,
  VED_MAX_MEDIA_BYTES,
  VED_MAX_OUTPUT_BYTES,
} from "./node-studio/ved-render-authorization.js";
import { StudioError } from "./node-studio/types.js";
import * as billing from "./node-billing/helpers.js"; // house worker.ts idiom: the helpers namespace IS the BillingService surface
import { Input, ALL_FORMATS, FilePathSource } from "mediabunny"; // MPL-2.0, already a project dependency

// --- config -----------------------------------------------------------------
const ENABLED = process.env.STUDIO_VED_RENDER_ENABLED === "1";
const WORKER_ID = `ved-render-${process.env.HOSTNAME ?? "local"}-${randomUUID().slice(0, 8)}`;
const LEASE_MS = 60_000; // extended by heartbeat; bounded by run timeout
const HEARTBEAT_MS = 15_000;
const CLAIM_POLL_MS = 2_000;
const ORPHAN_SWEEP_MS = 30_000;
const CANCEL_POLL_MS = 2_000;
const BUNDLE_DIR = process.env.VED_RENDER_BUNDLE_DIR ?? "/app/ved-render-bundle";
const CHROMIUM_PATH = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
// Resource bounds (review point 4). Input bound is per asset; output bound is
// total per job. Document size is bounded at enqueue (input_snapshot jsonb).
// Resource bounds are SINGLE-SOURCED in node-studio/ved-render-authorization.ts
// (HIS v9 point 9): enqueue and claim enforce the identical numbers.
const MAX_MEDIA_BYTES = VED_MAX_MEDIA_BYTES;
const MAX_FONT_BYTES = 16 * 1024 * 1024; // per owned subset binary - MUST equal
// VED_MAX_FONT_BYTES (opencut-core/platform/ved-render-bounds.ts); the worker
// runs outside the page bundle, so the twin constant is kept in sync by review.
const MAX_FONT_CACHE_BYTES = 128 * 1024 * 1024; // MUST equal VED_MAX_FONT_CACHE_BYTES
const MAX_JOB_FONT_EXPANDED_BYTES = 256 * 1024 * 1024; // MUST equal VED_MAX_JOB_FONT_EXPANDED_BYTES
const MAX_OUTPUT_BYTES = VED_MAX_OUTPUT_BYTES;
const FREE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // house rule: free/credit-only = 30d

const SPOOL_DIR = process.env.VED_RENDER_SPOOL_DIR ?? "/var/tmp/ved-spool";

/** Disk-backed output spool (HIS v10 point 10): the encoded render (up to
 *  the 1GiB bound) appends to a FILE with backpressure + an incremental
 *  sha256, never to an in-memory Buffer[]. */
class OutputSpool {
  readonly filePath: string;

  private stream: WriteStream | null = null;

  private hash = createHash("sha256");

  bytesWritten = 0;

  overflowed = false;

  private failed: Error | null = null;

  get failedError(): boolean {
    return this.failed != null;
  }

  constructor(jobId: string) {
    this.filePath = join(SPOOL_DIR, `out-${jobId}-${randomUUID()}`);
  }

  /** false = apply backpressure (caller pauses until onDrain fires). */
  accept(chunk: Buffer): boolean {
    if (this.overflowed || this.failed) return true; // already terminal
    this.bytesWritten += chunk.byteLength;
    if (this.bytesWritten > MAX_OUTPUT_BYTES) {
      this.overflowed = true;
      this.discard();
      return true;
    }

    this.hash.update(chunk);
    if (!this.stream) {
      this.stream = createWriteStream(this.filePath);
      this.stream.on("error", (e) => {
        this.failed = e;
      });
    }

    const ok = this.stream.write(chunk);
    return ok;
  }

  onDrain(fn: () => void): void {
    // Fire on drain OR error (HIS v11 area 9): a disk error without a
    // matching drain must not pause the output request forever.
    if (!this.stream || this.failed) return fn();
    const s = this.stream;
    const done = () => {
      s.off("error", onErr);
      fn();
    };
    const onErr = () => {
      s.off("drain", done);
      fn();
    };
    s.once("drain", done);
    s.once("error", onErr);
  }

  async finalize(): Promise<void> {
    if (this.failed) throw this.failed;
    if (!this.stream) return;
    const s = this.stream;
    this.stream = null;
    await new Promise<void>((resolve, reject) => {
      s.end(() => resolve());
      s.on("error", reject);
    });
    if (this.failed) throw this.failed;
  }

  discard(): void {
    this.stream?.destroy();
    this.stream = null;
  }

  get sha256Hex(): string {
    return this.hash.digest("hex");
  }

  async cleanup(): Promise<void> {
    this.discard();
    await unlink(this.filePath).catch(() => {});
  }
}

// Static content types for the bundle server. The bundle is build output
// (hashed files); anything else is 404.
const BUNDLE_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

type JobRow = typeof studioVedRenderJobs.$inferSelect;

interface SnapshotAsset {
  assetId: string;
  objectKey: string;
  contentSha256: string | null;
  contentType: string;
  fileName: string;
  sizeBytes: number;
  mediaMetadata: unknown;
}

interface InputSnapshot {
  document: unknown;
  version: number;
  assets: SnapshotAsset[];
}

// --- claim / heartbeat / settle ----------------------------------------------

interface ClaimedJob {
  job: JobRow;
  claimToken: string;
}

/** Atomically claim one queued (or expired-lease) job with a FRESH claim
 *  token, then re-check the live ACL state under the same tx (review point
 *  1): the workflow row must still exist, the node must still be a
 *  video_edit node in the LIVE graph, and the owner must not be suspended.
 *  A revoked/deleted input is settled failed, never rendered.
 *
 *  LOCK ORDER (HIS v10 point 5): the entity fence (user advisory + sorted
 *  workflow locks via the shared fencedVedRenderAuthorization) is taken
 *  BEFORE the job row lock - the identical order as enqueue and publish.
 *  The previous job-first order inverted against enqueue's workflow-first
 *  order. The candidate is read OUTSIDE any lock (inputSnapshot is pinned
 *  at enqueue and immutable, so it only SIZES the fence); the lease CAS
 *  re-validates claimability inside the fenced tx, and a lost CAS or a
 *  moved reference set rolls the tx back untouched. */
async function claimNextJob(): Promise<ClaimedJob | null> {
  const [candidate] = await db
    .select({
      id: studioVedRenderJobs.id,
      userId: studioVedRenderJobs.userId,
      workflowId: studioVedRenderJobs.workflowId,
      nodeId: studioVedRenderJobs.nodeId,
      inputSnapshot: studioVedRenderJobs.inputSnapshot,
    })
    .from(studioVedRenderJobs)
    .where(
      sql`(status = 'queued'
			OR (status IN ('leased', 'running') AND lease_expires_at < now()))
		  AND attempts < max_attempts`,
    )
    .orderBy(studioVedRenderJobs.createdAt)
    .limit(1);
  if (!candidate) return null;

  try {
    return await db.transaction(async (tx) => {
      const claimToken = randomUUID();
      // Fence FIRST: user advisory + sorted workflow locks + the SAME
      // complete authorization guard enqueue/publish run - suspension,
      // subscription, owner, workflow status, entitlement, node kind
      // from the locked graph, and the full input-asset guard over the
      // pinned snapshot refs.
      let invalid: string | null = null;
      try {
        await fencedVedRenderAuthorization(
          tx,
          { billing },
          {
            userId: candidate.userId,
            workflowId: candidate.workflowId,
            nodeId: candidate.nodeId,
            assetIds: vedSnapshotAssetIdsOf(candidate.inputSnapshot),
          },
        );
      } catch (error) {
        if (error instanceof StudioError && error.code === "reference_changed") throw error; // roll back; retry next pass
        invalid = error instanceof StudioError ? error.code : "authorization_check_failed";
      }

      // Lease CAS AFTER the fence: the row locks only now, and only if
      // STILL claimable (another worker may have taken it while this tx
      // fenced). Drizzle returning: camelCase JobRow (review point 4).
      const rows = await tx
        .update(studioVedRenderJobs)
        .set({
          status: "leased",
          leaseOwner: WORKER_ID,
          claimToken,
          leaseExpiresAt: sql`now() + (${LEASE_MS} || ' milliseconds')::interval`,
          heartbeatAt: sql`now()`,
          startedAt: sql`coalesce(${studioVedRenderJobs.startedAt}, now())`,
          attempts: sql`${studioVedRenderJobs.attempts} + 1`,
        } as unknown as Partial<typeof studioVedRenderJobs.$inferInsert>)
        .where(
          sql`${studioVedRenderJobs.id} = ${candidate.id}
					AND (status = 'queued'
						OR (status IN ('leased', 'running') AND lease_expires_at < now()))
					AND attempts < max_attempts`,
        )
        .returning();
      const job = rows[0] ?? null;
      if (!job) return null;
      // Runtime bounds over the PINNED snapshot (HIS v9 point 9): the SAME
      // pure check the API runs at enqueue - duration, aggregate input
      // bytes/count, canvas/export pixels - all before work starts.
      const snap = job.inputSnapshot as InputSnapshot;
      const overBound = vedRenderBoundViolation({
        document: snap?.document,
        assets: snap?.assets ?? [],
        params: job.params as Record<string, unknown>,
      });
      if (overBound || invalid) {
        // Terminal fail under the same claim fence; NO retry - requeueing
        // a job whose input is gone would loop forever.
        const code = overBound ?? invalid ?? "authorization_check_failed";
        await tx.execute(sql`
				UPDATE studio_ved_render_jobs
				SET status = 'failed',
					lease_owner = NULL, claim_token = NULL, lease_expires_at = NULL,
					error_code = ${code},
					error_message = 'Render input no longer valid at claim time.',
					finished_at = now()
				WHERE id = ${job.id} AND claim_token = ${claimToken}::uuid
			`);
        return null;
      }

      return { job, claimToken };
    });
  } catch (error) {
    // reference_changed during the fence: nothing was leased (the tx
    // rolled back); the next sweep pass re-discovers and retries.
    if (error instanceof StudioError && error.code === "reference_changed") return null;
    throw error;
  }
}

/** Extend the lease only while this claim still owns it AND the DB-time
 *  lease has not expired (review point 2). false = lease lost. */
async function heartbeat(jobId: string, claimToken: string): Promise<boolean> {
  // DB-clock expiry (review point 5: Date.now() is worker-local drift), and
  // cancel_requested is PRESERVED - a heartbeat must never erase a pending
  // cancel before the cancel poll sees it.
  const rows = await db
    .update(studioVedRenderJobs)
    .set({
      heartbeatAt: sql`now()`,
      leaseExpiresAt: sql`now() + (${LEASE_MS} || ' milliseconds')::interval`,
      status: sql`CASE WHEN ${studioVedRenderJobs.status} = 'cancel_requested' THEN 'cancel_requested' ELSE 'running' END`,
    } as unknown as Partial<typeof studioVedRenderJobs.$inferInsert>)
    .where(
      and(
        eq(studioVedRenderJobs.id, jobId),
        eq(studioVedRenderJobs.claimToken, claimToken),
        sql`${studioVedRenderJobs.leaseExpiresAt} > clock_timestamp()`,
        inArray(studioVedRenderJobs.status, ["leased", "running", "cancel_requested"]),
      ),
    )
    .returning({ id: studioVedRenderJobs.id });
  return rows.length === 1;
}

/** Fenced terminal transition (claim token + DB-time lease); false = lease
 *  lost, caller must NOT publish. */
async function settleJob(
  jobId: string,
  claimToken: string,
  patch: Partial<typeof studioVedRenderJobs.$inferInsert>,
): Promise<boolean> {
  const terminal = patch.status === "succeeded" || patch.status === "failed" || patch.status === "canceled";
  const rows = await db
    .update(studioVedRenderJobs)
    .set({
      ...patch,
      finishedAt: terminal ? new Date() : null,
      leaseOwner: null, // lease_check: owner+token present exactly while leased/running/cancel_requested
      claimToken: null,
      leaseExpiresAt: null,
    })
    .where(
      and(
        eq(studioVedRenderJobs.id, jobId),
        eq(studioVedRenderJobs.claimToken, claimToken),
        sql`${studioVedRenderJobs.leaseExpiresAt} > clock_timestamp()`,
        inArray(studioVedRenderJobs.status, ["leased", "running", "cancel_requested"]),
      ),
    )
    .returning({ id: studioVedRenderJobs.id });
  return rows.length === 1;
}

/** Orphan recovery (review point 2): an expired cancel_requested lease is
 *  TERMINAL canceled - never requeued; an expired leased/running lease is
 *  retried while attempts remain, failed otherwise. */
async function sweepOrphans(): Promise<void> {
  await db.execute(sql`
		UPDATE studio_ved_render_jobs
		SET status = 'canceled',
			lease_owner = NULL, claim_token = NULL, lease_expires_at = NULL,
			error_code = 'canceled',
			error_message = 'Canceled; the leased worker never acknowledged.',
			finished_at = now()
		WHERE status = 'cancel_requested'
		  AND lease_expires_at < now()
	`);
  await db.execute(sql`
		UPDATE studio_ved_render_jobs
		SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
			lease_owner = NULL, claim_token = NULL, lease_expires_at = NULL,
			error_code = 'worker_lost',
			error_message = 'Render worker lease expired (worker lost or hung).',
			finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END
		WHERE status IN ('leased', 'running')
		  AND lease_expires_at < now()
	`);
}

/** Run-lifetime recovery (HIS v9 point 7): a video_edit run row created for
 *  a render whose outcome became unknown must not remain 'running' forever
 *  (a running run blocks delete). Past the job timeout + lease margin it is
 *  durably failed; a genuinely committed publish never matches because its
 *  settle already marked the run succeeded. */
/** Run lifetime recovery (HIS v11 area 8): a VED run is reaped ONLY when its
 *  render job can no longer legitimately publish - no job row references the
 *  run, the job is terminal, or its lease has ACTUALLY expired. Age alone
 *  says nothing: run_timeout_seconds can reach 7200s and the output upload
 *  follows inside the publish tx. */
async function sweepVedRunRecovery(): Promise<void> {
  await db.execute(sql`
		UPDATE studio_node_runs r
		SET status = 'failed', error_message = 'Render attempt no longer has a live job.'
		WHERE r.node_type = 'video_edit' AND r.status = 'running'
		  AND NOT EXISTS (
			SELECT 1 FROM studio_ved_object_attempts a
			JOIN studio_ved_render_jobs j ON j.id = a.job_id
			WHERE a.run_id = r.id AND (
			  (j.claim_token = a.claim_token AND j.status IN ('leased','running','cancel_requested') AND j.lease_expires_at > clock_timestamp())
			  OR (j.status = 'succeeded' AND j.output_run_id = r.id)
			)
		  )
		  AND r.created_at < clock_timestamp() - interval '15 minutes'
	`);
}

/** Object-attempt sweeper (HIS v9 point 7, v10 point 6): resolve
 *  unpublished, unswept manifests against DURABLE job/lease state - never
 *  age alone. An attempt is eligible only when its job can no longer
 *  legitimately publish: the job row is gone or terminal (job_id SET NULL /
 *  failed / canceled / succeeded), or its lease is expired past the margin
 *  (run_timeout_seconds can reach 7200s, so 30min of age says nothing about
 *  a live publish). A job that settled succeeded with this run attached is
 *  a proven late commit - stamp publishedAt, never delete. Otherwise delete
 *  the object and stamp sweptAt ONLY after the delete CONFIRMS: a failed
 *  deletion leaves sweptAt NULL so the next pass retries (S3/R2 delete is
 *  idempotent on missing keys, so success means gone). Bounded batch. */
async function sweepObjectAttempts(): Promise<void> {
  const leaseMarginBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const rows = await db
    .select({
      objectKey: studioVedObjectAttempts.objectKey,
      jobId: studioVedObjectAttempts.jobId,
      runId: studioVedObjectAttempts.runId,
      jobStatus: studioVedRenderJobs.status,
      jobOutputRunId: studioVedRenderJobs.outputRunId,
      jobLeaseExpiresAt: studioVedRenderJobs.leaseExpiresAt,
    })
    .from(studioVedObjectAttempts)
    .leftJoin(studioVedRenderJobs, eq(studioVedObjectAttempts.jobId, studioVedRenderJobs.id))
    .where(
      and(
        sql`${studioVedObjectAttempts.publishedAt} IS NULL`,
        sql`${studioVedObjectAttempts.sweptAt} IS NULL`,
        or(
          sql`${studioVedObjectAttempts.jobId} IS NULL`,
          inArray(studioVedRenderJobs.status, ["failed", "canceled", "succeeded"]),
          and(
            inArray(studioVedRenderJobs.status, ["leased", "running", "cancel_requested"]),
            sql`${studioVedRenderJobs.leaseExpiresAt} < ${leaseMarginBefore}`,
          ),
          // Requeue/new lease MINTS a fresh claim token (HIS v12 recovery
          // nuance): an attempt whose token no longer matches the job's
          // current token can never pass the publish CAS, so it is sweep
          // eligible now instead of waiting for the job to go terminal.
          sql`${studioVedRenderJobs.claimToken} IS DISTINCT FROM ${studioVedObjectAttempts.claimToken}`,
        ),
      ),
    )
    .limit(20);
  for (const row of rows) {
    try {
      // Keep both locks THROUGH delete and manifest settlement. Publisher
      // takes the same job -> attempt order before attaching any output.
      await db.transaction(async (tx: any) => {
        const [job] = row.jobId
          ? await tx.select().from(studioVedRenderJobs).where(eq(studioVedRenderJobs.id, row.jobId)).for("update")
          : [];
        const [attempt] = await tx
          .select()
          .from(studioVedObjectAttempts)
          .where(eq(studioVedObjectAttempts.objectKey, row.objectKey))
          .for("update");
        if (!attempt || attempt.publishedAt || attempt.sweptAt) return;
        if (job?.status === "succeeded" && job.outputRunId === attempt.runId) {
          await tx
            .update(studioVedObjectAttempts)
            .set({ publishedAt: new Date() })
            .where(eq(studioVedObjectAttempts.objectKey, row.objectKey));
          return;
        }

        const exactLive =
          job &&
          job.claimToken === attempt.claimToken &&
          ["leased", "running", "cancel_requested"].includes(job.status) &&
          job.leaseExpiresAt &&
          job.leaseExpiresAt.getTime() > Date.now();
        if (exactLive) return;
        await deleteObject(row.objectKey);
        await tx
          .update(studioVedObjectAttempts)
          .set({ sweptAt: new Date() })
          .where(eq(studioVedObjectAttempts.objectKey, row.objectKey));
      });
    } catch (error) {
      console.error(`object-attempt sweep will retry ${row.objectKey}:`, error);
    }
  }
}

// --- loopback bundle + media bridge ------------------------------------------

/** One server per job: serves the static render bundle, the token-guarded
 *  /media/<assetId> bridge (bytes streamed server-side from R2 with
 *  redirect/size/hash bounds - review point 4), and the bounded streaming
 *  /output sink the page POSTs render bytes back to (no JSON number array
 *  through page.evaluate - review point 4). The token travels in the
 *  x-ved-token header (injected via init script), never in a URL (review
 *  point 6). */
async function startJobServer(
  snapshot: InputSnapshot,
  token: string,
  outputSink: OutputSpool,
  jobAbort: AbortSignal,
  jobUserId: string, // owned-font bridge: content rows must belong to the JOB's owner
): Promise<{ server: Server; baseUrl: string; destroyConnections: () => void }> {
  const byAssetId = new Map(snapshot.assets.map((a) => [a.assetId, a]));
  // Declared font bridge (HIS v13 area 1): the render page is
  // network-contained to loopback, so declared font binaries are fetched
  // HERE (worker egress), digest-verified against the document's pin, and
  // served to the page by index - the mutable css2 path never runs in the
  // worker, and a drifted upstream fails the job closed.
  const declaredFonts =
    (
      snapshot.document as {
        fonts?: Array<{
          family: string;
          weight: number;
          style: string;
          assets: Array<{ url: string; sha256: string; unicodeRange?: string; contentId?: string }>;
        }>;
      }
    ).fonts ?? [];
  const fontCache = new Map<string, Buffer>();
  // Aggregate budgets (HIS v15): the cache holds real decoded bytes and the
  // DECLARED EXPANDED sum charges compression ratio, both bounded per job.
  let fontCacheBytes = 0;
  let fontExpandedBytes = 0;
  const fontExpandedSeen = new Set<string>();
  // Connection inventory (HIS v10 point 10): cancellation/timeout destroys
  // live sockets - closing the server alone lets in-flight streams run on.
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (
          url.pathname.startsWith("/media/") ||
          url.pathname === "/output" ||
          url.pathname.startsWith("/fonts/declared/")
        ) {
          if (req.headers["x-ved-token"] !== token) {
            res.writeHead(403).end("forbidden");
            return;
          }
        }

        if (url.pathname.startsWith("/media/")) {
          const assetId = decodeURIComponent(url.pathname.slice("/media/".length));
          const asset = byAssetId.get(assetId);
          if (!asset) {
            res.writeHead(404).end("unknown asset");
            return;
          }

          if (asset.sizeBytes > MAX_MEDIA_BYTES) {
            res.writeHead(413).end("asset exceeds worker input bound");
            return;
          }

          const signed = await signedGetUrl(asset.objectKey, 300);
          // Redirect guard: the signed URL must resolve directly; a
          // redirect target is outside the worker's trust boundary.
          // Job abort tears the server->R2 fetch down too (HIS v10
          // point 10): context close alone never aborted this.
          const upstream = await fetch(signed, { redirect: "error", signal: jobAbort });
          if (!upstream.ok || !upstream.body) {
            res.writeHead(502).end(`upstream ${upstream.status}`);
            return;
          }

          const declared = Number(upstream.headers.get("content-length") ?? asset.sizeBytes);
          if (declared > MAX_MEDIA_BYTES) {
            res.writeHead(413).end("upstream exceeds worker input bound");
            return;
          }

          res.writeHead(200, {
            "content-type": asset.contentType,
            "content-length": String(declared),
            "cache-control": "no-store",
          });
          // STREAM with a byte counter + optional sha verification; abort
          // mid-stream on overflow instead of buffering the whole input.
          let seen = 0;
          const hash = asset.contentSha256 ? createHash("sha256") : null;
          const nodeStream = Readable.fromWeb(upstream.body as import("stream/web").ReadableStream);
          nodeStream.on("data", (chunk: Buffer) => {
            seen += chunk.byteLength;
            hash?.update(chunk);
            if (seen > MAX_MEDIA_BYTES) nodeStream.destroy(new Error("input bound exceeded"));
          });
          nodeStream.on("error", () => res.destroy());
          nodeStream.on("end", () => {
            if (hash && hash.digest("hex") !== asset.contentSha256) {
              console.error(`media hash mismatch for ${assetId}`);
              res.destroy();
            }
          });
          nodeStream.pipe(res);
          return;
        }

        if (url.pathname.startsWith("/fonts/declared/")) {
          // Index-addressed into the job's OWN declared faces: no
          // arbitrary URL fetch, no credential surface, digest-pinned.
          const parts = url.pathname.slice("/fonts/declared/".length).split("/");
          const faceIndex = Number(parts[0]);
          const assetIndex = Number(parts[1]);
          const asset =
            Number.isInteger(faceIndex) && Number.isInteger(assetIndex)
              ? declaredFonts[faceIndex]?.assets?.[assetIndex]
              : undefined;
          // OWNED BYTES ONLY (HIS arch B): the render page never fetches a
          // provider URL. The pin must carry the owned content id; the
          // bridge resolves it to the user's owned object and streams it
          // with the same byte bound + digest verification. A pin
          // without an owned content id (pre-arch-B snapshot) fails
          // closed - never substituted, never fetched live.
          const contentId = asset?.contentId;
          if (!asset || !contentId || !/^[0-9a-fA-F-]{36}$/.test(contentId)) {
            res.writeHead(422).end("declared font is not owned storage");
            return;
          }

          const cacheKey = `c/${contentId}`;
          let bytes = fontCache.get(cacheKey);
          if (!bytes) {
            // Ownership + pin binding: the content row must belong to the
            // JOB's user and its server-computed digest must equal the
            // document pin. A known digest never grants another user's
            // content, and a drifted row fails the render.
            const row = (
              await db
                .select({
                  userId: studioVedFontContents.userId,
                  objectKey: studioVedFontContents.objectKey,
                  sha256: studioVedFontContents.sha256,
                  sizeBytes: studioVedFontContents.sizeBytes,
                  expandedBytes: studioVedFontContents.expandedBytes,
                  state: studioVedFontContents.state,
                })
                .from(studioVedFontContents)
                .where(eq(studioVedFontContents.id, contentId))
                .limit(1)
            )[0];
            if (!row || row.state !== "active" || row.userId !== jobUserId || row.sha256 !== asset.sha256) {
              res.writeHead(422).end("declared font ownership/digest mismatch");
              return;
            }

            if (row.sizeBytes > MAX_FONT_BYTES) {
              res.writeHead(413).end("font exceeds bound");
              return;
            }

            const st = studioStorage();
            if (!st) {
              res.writeHead(503).end("storage unavailable");
              return;
            }

            let obj;
            try {
              obj = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: row.objectKey }), {
                abortSignal: jobAbort,
              });
            } catch {
              res.writeHead(502).end("owned font object unreadable");
              return;
            }

            if (!obj.Body) {
              res.writeHead(502).end("owned font object empty");
              return;
            }

            const chunks: Buffer[] = [];
            let seen = 0;
            const nodeStream = obj.Body as NodeJS.ReadableStream;
            for await (const chunk of nodeStream) {
              seen += (chunk as Buffer).byteLength;
              if (seen > MAX_FONT_BYTES) {
                (nodeStream as any).destroy?.(new Error("font bound exceeded"));
                res.writeHead(413).end("font exceeds bound");
                return;
              }

              chunks.push(chunk as Buffer);
            }

            bytes = Buffer.concat(chunks);
            // Digest verification (HIS v13 area 1): bytes that drifted
            // from the document's pin FAIL the render - never substitute.
            if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
              res.writeHead(422).end("declared font digest mismatch");
              return;
            }

            // Declared-expanded budget: charge the row's server-computed
            // decompressed size once per distinct content.
            if (!fontExpandedSeen.has(contentId)) {
              fontExpandedBytes += row.expandedBytes ?? bytes.byteLength;
              fontExpandedSeen.add(contentId);
              if (fontExpandedBytes > MAX_JOB_FONT_EXPANDED_BYTES) {
                res.writeHead(413).end("job font expanded budget exceeded");
                return;
              }
            }

            // Aggregate cache budget: decoded bytes held for this job.
            if (fontCacheBytes + bytes.byteLength > MAX_FONT_CACHE_BYTES) {
              res.writeHead(413).end("font cache budget exceeded");
              return;
            }

            fontCache.set(cacheKey, bytes);
            fontCacheBytes += bytes.byteLength;
          }

          res.writeHead(200, {
            "content-type": "font/woff2",
            "content-length": String(bytes.byteLength),
            "cache-control": "no-store",
          });
          res.end(bytes);
          return;
        }

        if (url.pathname === "/output" && req.method === "POST") {
          // Bounded streaming sink to a DISK SPOOL (HIS v10 point 10):
          // chunks append to a file with real backpressure (the
          // request pauses while the disk drains); memory holds at
          // most in-flight chunks. A destroyed over-cap request MARKS
          // the aggregate overflow (HIS v9 point 9): a truncated
          // upload must fail the job, never publish short.
          req.on("data", (chunk: Buffer) => {
            if (!outputSink.accept(chunk)) {
              req.pause();
              outputSink.onDrain(() => {
                if (outputSink.failedError) req.destroy(new Error("output spool disk error"));
                else req.resume();
              });
            }

            // Overflow OR disk failure terminates the upload; a
            // failed spool must not let the page stream forever.
            if (outputSink.overflowed || outputSink.failedError) req.destroy();
          });
          req.on("end", () => {
            void outputSink
              .finalize()
              .then(() => {
                res.writeHead(outputSink.overflowed ? 413 : 200).end();
              })
              .catch(() => res.destroy());
          });
          req.on("error", () => {
            outputSink.discard();
            res.destroy();
          });
          return;
        }

        // Static bundle. Path is normalized and confined to BUNDLE_DIR.
        const rel = normalize(url.pathname === "/" ? "/render.html" : url.pathname).replace(/^(\.\.[/\\])+/, "");
        const file = join(BUNDLE_DIR, rel);
        if (!file.startsWith(BUNDLE_DIR)) {
          res.writeHead(403).end("forbidden");
          return;
        }

        const body = await readFile(file);
        res.writeHead(200, { "content-type": BUNDLE_MIME[extname(file)] ?? "application/octet-stream" });
        res.end(body);
      } catch {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      }
    })();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("job server failed to bind");
  const destroyConnections = () => {
    for (const socket of sockets) socket.destroy();
  };
  return { server, baseUrl: `http://127.0.0.1:${address.port}`, destroyConnections };
}

// --- headless page drive -------------------------------------------------------

interface PageRenderResult {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
}

async function renderInPage(
  page: Page,
  baseUrl: string,
  job: JobRow,
  snapshot: InputSnapshot,
  token: string,
  shouldCancel: () => boolean,
): Promise<PageRenderResult> {
  // The cancel binding must exist before any in-page poll can call it; the
  // token is injected as a page global (header use, never a URL).
  await page.exposeFunction("__vedRenderShouldCancel", shouldCancel);
  await page.addInitScript((t) => {
    (window as unknown as { __VED_TOKEN__: string }).__VED_TOKEN__ = t;
  }, token);
  await page.goto(`${baseUrl}/render.html`, { waitUntil: "load" });
  await page.waitForFunction(
    () => (window as unknown as { __vedRender?: { ready?: boolean } }).__vedRender?.ready === true,
    null,
    { timeout: 60_000 },
  );

  // Inject the pinned snapshot. Media refs point at the header-guarded
  // bridge; the document's OWN mediaAssets ids travel with each descriptor
  // so the page binds by the authoritative id (review point 5).
  await page.evaluate(
    ([payload]) =>
      (window as unknown as { __vedRender: { load: (p: unknown) => Promise<void> } }).__vedRender.load(payload),
    [
      {
        document: snapshot.document,
        assets: snapshot.assets.map((a) => ({
          assetId: a.assetId,
          url: `${baseUrl}/media/${encodeURIComponent(a.assetId)}`,
          name: a.fileName,
          mimeType: a.contentType,
          metadata: a.mediaMetadata,
        })),
        outputUrl: `${baseUrl}/output`,
      },
    ] as const,
  );

  const params = (job.params ?? {}) as Record<string, unknown>;
  const request =
    job.kind === "frame"
      ? {
          kind: "frame" as const,
          timeSeconds: Number(params.timeSeconds ?? 0),
          width: Number(params.width ?? 0) || undefined,
          height: Number(params.height ?? 0) || undefined,
        }
      : {
          kind: "export" as const,
          options: {
            format: String(params.format ?? "mp4"),
            quality: String(params.quality ?? "medium"),
            fps: params.fps == null ? undefined : (params.fps as ExportOptions["fps"]), // rational FrameRate end to end (HIS v11)
            includeAudio: Boolean(params.includeAudio),
          },
        };

  // Drive the render; bytes go back via the /output POST, NOT through this
  // evaluate's return value (review point 4).
  return (await page.evaluate(
    async ([req]) => {
      const api = window as unknown as {
        __vedRender: {
          renderProject: (o: unknown) => Promise<{ success: boolean; error?: string; cancelled?: boolean }>;
          renderFrame: (o: {
            timeSeconds: number;
            width?: number;
            height?: number;
          }) => Promise<{ success: boolean; error?: string }>;
          cancel: () => void;
        };
        __vedRenderShouldCancel: () => Promise<boolean>;
      };
      const onCancelPoll = setInterval(async () => {
        try {
          if (await api.__vedRenderShouldCancel()) api.__vedRender.cancel?.();
        } catch {
          /* poll errors are non-fatal; the next tick retries */
        }
      }, 1000);
      try {
        const result =
          req.kind === "frame"
            ? await api.__vedRender.renderFrame(req)
            : await api.__vedRender.renderProject(req.options);
        return { ok: result.success, cancelled: "cancelled" in result ? result.cancelled : false, error: result.error };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        clearInterval(onCancelPoll);
        // Free input spool files as soon as the render settles (HIS
        // v11 area 9); the next page's startup sweep covers crashes.
        try {
          await (api.__vedRender as { releaseInputSpool?: () => Promise<void> }).releaseInputSpool?.();
        } catch {
          /* best-effort */
        }
      }
    },
    [request] as const,
  )) as PageRenderResult;
}

// --- job execution -------------------------------------------------------------

async function runJob(job: JobRow, claimToken: string): Promise<void> {
  const snapshot = job.inputSnapshot as InputSnapshot;
  const token = randomUUID(); // per-job bridge token (header-carried)
  // Disk spool + job-scope abort (HIS v10 point 10): output never buffers
  // in memory, and cancellation tears down bridge fetches AND sockets.
  await mkdir(SPOOL_DIR, { recursive: true });
  const outputSpool = new OutputSpool(job.id);
  const profilePath = await mkdtemp(join(SPOOL_DIR, "profile-"));
  const jobAbort = new AbortController();
  const { server, baseUrl, destroyConnections } = await startJobServer(
    snapshot,
    token,
    outputSpool,
    jobAbort.signal,
    job.userId,
  );
  let context: BrowserContext | null = null;
  let cancelled = false;
  let lost = false;
  const stopIo = () => {
    jobAbort.abort();
    destroyConnections();
  };

  const reserveGuard = createSpoolReserveGuard(
    () => checkSpoolSpace(SPOOL_DIR, VED_SPOOL_RESERVE_BYTES),
    () => {
      stopIo();
      void context?.close().catch(() => {});
    },
  );
  const heartbeatTimer = setInterval(() => {
    // Errors are handled (review point 2: no unhandled async interval).
    void heartbeat(job.id, claimToken)
      .then((ok) => {
        if (!ok) {
          lost = true;
          // Immediately kill the render context + media stream (review
          // point 2): a lost lease stops work NOW, not at the next poll.
          stopIo();
          void context?.close().catch(() => {});
        }
      })
      .catch((error) => {
        // A heartbeat ERROR means the lease state is unprovable (HIS v9
        // point 9): stop now, same as a lost lease - orphan recovery
        // owns the row after lease expiry.
        console.error("heartbeat failed; stopping render:", error);
        lost = true;
        stopIo();
        void context?.close().catch(() => {});
      });
  }, HEARTBEAT_MS);
  heartbeatTimer.unref?.();

  const cancelTimer = setInterval(() => {
    void (async () => {
      const [row] = await db
        .select({ status: studioVedRenderJobs.status })
        .from(studioVedRenderJobs)
        .where(eq(studioVedRenderJobs.id, job.id));
      if (row?.status === "cancel_requested") cancelled = true;
    })().catch(() => {});
  }, CANCEL_POLL_MS);
  cancelTimer.unref?.();

  try {
    await reserveGuard.verify();
    context = await chromium.launchPersistentContext(profilePath, {
      executablePath: CHROMIUM_PATH,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-crash-reporter", "--disk-cache-size=67108864"],
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
      // The page is our own bundle; media comes from the loopback bridge.
      bypassCSP: false,
    });
    // Network containment (review point 6): every non-loopback request is
    // aborted; the page has no route to the outside.
    await context.route("**/*", (route) => {
      const host = new URL(route.request().url()).hostname;
      if (host === "127.0.0.1" || host === "localhost") return route.continue();
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    const timeoutMs = (job.runTimeoutSeconds ?? 900) * 1000;
    page.setDefaultTimeout(timeoutMs);

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const renderPromise = renderInPage(page, baseUrl, job, snapshot, token, () => cancelled || lost);
    renderPromise.catch(() => {}); // the race loser must never surface as an unhandled rejection (the context close cancels it)
    const result = await Promise.race([
      renderPromise,
      new Promise<PageRenderResult>((resolve) => {
        timeoutHandle = setTimeout(() => resolve({ ok: false, error: `run timeout ${timeoutMs}ms` }), timeoutMs);
      }),
    ]);
    if (timeoutHandle) clearTimeout(timeoutHandle); // review point 6: timer cleared

    if (lost) return; // lease lost mid-run: orphan recovery owns the row
    if (!result.ok && !result.cancelled && !cancelled) {
      // Timeout/render failure: the race resolved but the page's render
      // promise may still be running (HIS v9 point 9). Aborting the
      // bridge + destroying sockets cancels the media stream; closing
      // the context cancels through the network stack AND the encoder.
      stopIo();
      await context?.close().catch(() => {});
      context = null;
    }

    if (cancelled || result.cancelled) {
      await settleJob(job.id, claimToken, {
        status: "canceled",
        errorCode: "canceled",
        errorMessage: "Canceled by user.",
      });
      return;
    }

    if (!result.ok) {
      await failOrRetry(job, claimToken, result.error ?? "render produced no output");
      return;
    }

    if (outputSpool.failedError) {
      await failOrRetry(job, claimToken, "output spool disk error");
      return;
    }

    if (outputSpool.overflowed) {
      await failOrRetry(job, claimToken, "render output exceeded the worker output bound");
      return;
    }

    await reserveGuard.verify();
    await outputSpool.finalize(); // idempotent; disk errors fail this attempt
    const outputSize = outputSpool.bytesWritten;
    if (outputSize === 0) {
      await failOrRetry(job, claimToken, "render produced no output bytes");
      return;
    }

    if (!isFrameKind(job)) {
      // Contained-output probe (author's decision, replacing the deferred
      // probe-admission question): locally rendered bytes must parse as a
      // real media container BEFORE publish - a corrupt export fails the
      // job here instead of publishing unusable output.
      try {
        // Probe from the spool FILE (HIS v10 point 10): the bytes are
        // never read back into memory.
        const probe = new Input({ source: new FilePathSource(outputSpool.filePath), formats: ALL_FORMATS });
        try {
          const duration = await probe.computeDuration();
          if (!Number.isFinite(duration) || duration <= 0) throw new Error(`implausible duration ${duration}`);
        } finally {
          probe.dispose();
        }
      } catch (error) {
        await failOrRetry(
          job,
          claimToken,
          `output container probe failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
    }

    // --- Publish (review point 3): house storeOutputAsset pattern ----------
    // Run row FIRST (inside the publish tx), deterministic key from its id,
    // putBytes BEFORE the tx, RETAIN on unknown commit.
    const isFrame = job.kind === "frame";
    const ext = isFrame ? "png" : String((job.params as Record<string, unknown>).format ?? "mp4");
    const contentType = isFrame ? "image/png" : ext === "webm" ? "video/webm" : "video/mp4";
    const retention = String((job.params as Record<string, unknown>).outputRetention ?? "free30d");
    const expiresAt = retention === "plan" ? null : new Date(Date.now() + FREE_RETENTION_MS);

    // The run id feeds the object key, so create the run row in its own
    // short tx first, then publish bytes + asset + fenced settle inside the
    // quota tx (withStorageQuota: plan check + user advisory lock first -
    // house order, review point 4).
    const sha = outputSpool.sha256Hex;
    const { run, objectKey } = await db.transaction(async (tx: any) => {
      await fenceVedAccountMutation(tx, job.userId);
      const [locked] = await tx
        .select()
        .from(studioVedRenderJobs)
        .where(
          and(
            eq(studioVedRenderJobs.id, job.id),
            eq(studioVedRenderJobs.claimToken, claimToken),
            sql`${studioVedRenderJobs.leaseExpiresAt} > clock_timestamp()`,
          ),
        )
        .for("update");
      if (!locked) throw new Error("lease_lost_before_upload");
      const [run] = await tx
        .insert(studioNodeRuns)
        .values({
          workflowId: job.workflowId,
          nodeId: job.nodeId,
          userId: job.userId,
          nodeType: "video_edit",
          status: "running",
          idempotencyKey: `ved-render:${job.workflowId}:${job.nodeId}:${randomUUID()}`,
        })
        .returning({ id: studioNodeRuns.id });
      const objectKey = `studio/${job.workflowId}/${run.id}/0.${ext}`;
      await tx.insert(studioVedObjectAttempts).values({
        objectKey,
        jobId: job.id,
        runId: run.id,
        userId: job.userId,
        claimToken,
        sizeBytes: outputSize,
        sha256: sha,
        contentType,
      });
      return { run, objectKey };
    });
    // Streaming upload from the spool FILE (HIS v10 point 10): the output
    // crosses to R2 as a stream with an explicit ContentLength.
    // AbortSignal (HIS v11 area 9): lease loss aborts the R2 upload
    // mid-stream instead of publishing bytes for a job we no longer own.
    // Exact-attempt upload lock: cleanup cannot delete then have this
    // still-running PUT resurrect the key after sweptAt is stamped. Upload
    // holds ONLY its attempt row, never user/workflow/job locks. Heartbeat
    // can renew its job normally. Abort bounds a stalled upload too.
    await db.transaction(async (tx: any) => {
      const [attempt] = await tx
        .select()
        .from(studioVedObjectAttempts)
        .where(eq(studioVedObjectAttempts.objectKey, objectKey))
        .for("update");
      if (!attempt || attempt.sweptAt || attempt.claimToken !== claimToken) throw new Error("attempt_not_uploadable");
      await reserveGuard.verify();
      await putStream(
        objectKey,
        createReadStream(outputSpool.filePath),
        outputSize,
        contentType,
        AbortSignal.any([jobAbort.signal, AbortSignal.timeout(10 * 60_000)]),
      );
    });

    let committed = false;
    let prelocked: { entitlement: string | null } | undefined;
    try {
      await reserveGuard.verify();
      await withStorageQuota(
        billing,
        job.userId,
        outputSize,
        async (tx: any) => {
          reserveGuard.assertHealthy();
          // Publish runs the SAME fenced protocol as enqueue and claim
          // (HIS v10 point 5): user advisory + sorted workflow locks
          // (source workflows included - quota alone never serialized
          // source-asset entitlement/ref invalidation), then the
          // complete guard. The job-row settle comes after the fence.
          await fencedVedRenderAuthorization(
            tx,
            { billing },
            {
              userId: job.userId,
              workflowId: job.workflowId,
              nodeId: job.nodeId,
              assetIds: vedSnapshotAssetIdsOf(job.inputSnapshot),
            },
            prelocked,
          );
          const [lockedJob] = await tx
            .select()
            .from(studioVedRenderJobs)
            .where(
              and(
                eq(studioVedRenderJobs.id, job.id),
                eq(studioVedRenderJobs.claimToken, claimToken),
                sql`${studioVedRenderJobs.leaseExpiresAt} > clock_timestamp()`,
              ),
            )
            .for("update");
          const [attempt] = await tx
            .select()
            .from(studioVedObjectAttempts)
            .where(eq(studioVedObjectAttempts.objectKey, objectKey))
            .for("update");
          if (!lockedJob || !attempt || attempt.sweptAt || attempt.claimToken !== claimToken)
            throw new Error("lease_lost_at_publish");
          reserveGuard.assertHealthy();
          const [asset] = await tx
            .insert(studioAssets)
            .values({
              workflowId: job.workflowId,
              runId: run.id, // generated-output provenance (currentGeneratedReferences joins runs)
              userId: job.userId,
              kind: isFrame ? "image" : "video",
              source: "generated",
              acquisitionKind: "saved_output",
              objectKey,
              fileName: `ved-render-${job.id}.${ext}`,
              contentType,
              sizeBytes: outputSize,
              contentSha256: sha,
              expiresAt, // free-tier retention marker from enqueue-time plan state
            })
            .returning({ id: studioAssets.id });
          await tx.update(studioNodeRuns).set({ status: "succeeded" }).where(eq(studioNodeRuns.id, run.id));
          const settled = await tx
            .update(studioVedRenderJobs)
            .set({
              status: "succeeded",
              outputAssetId: asset.id,
              outputRunId: run.id,
              finishedAt: new Date(),
              leaseOwner: null, // lease_check coherence (migration 0002)
              claimToken: null,
              leaseExpiresAt: null,
              errorCode: null,
              errorMessage: null,
            })
            .where(
              and(
                eq(studioVedRenderJobs.id, job.id),
                eq(studioVedRenderJobs.claimToken, claimToken),
                sql`${studioVedRenderJobs.leaseExpiresAt} > clock_timestamp()`,
                inArray(studioVedRenderJobs.status, ["leased", "running"]),
              ),
            )
            .returning({ id: studioVedRenderJobs.id });
          reserveGuard.assertHealthy();
          if (settled.length !== 1) {
            // Lease lost inside the publish tx: roll back the asset insert
            // with the job update; orphan recovery owns the row.
            throw new Error("lease_lost_at_publish");
          }

          // Manifest: the object is now durably published (same tx).
          await tx
            .update(studioVedObjectAttempts)
            .set({ publishedAt: new Date() })
            .where(
              and(
                eq(studioVedObjectAttempts.objectKey, objectKey),
                eq(studioVedObjectAttempts.claimToken, claimToken), // exact-attempt binding
              ),
            );
        },
        {
          beforeUserLock: async (tx) => {
            prelocked = {
              entitlement: await lockVedRenderEntitlement(
                tx,
                { billing },
                { userId: job.userId, workflowId: job.workflowId },
              ),
            };
          },
        },
      );
      committed = true;
    } catch (error) {
      // House pattern (review point 3): cleanup ONLY a proven-unpublished
      // object. A lease-lost rollback is proven (the tx never committed);
      // an ambiguous failure (network cut after commit) RETAINS the object.
      if (error instanceof Error && error.message === "lease_lost_at_publish") {
        // Proven rollback: the run row never attaches; mark it failed so
        // it cannot linger as a forever-running row (HIS v9 point 7).
        await db
          .update(studioNodeRuns)
          .set({ status: "failed", errorMessage: "publish rolled back (lease lost)" })
          .where(eq(studioNodeRuns.id, run.id))
          .catch(() => {});
        // Delete BEFORE stamping (HIS v10 point 6): a failed delete leaves
        // sweptAt NULL so the object-attempt sweeper retries; stamping
        // first would permanently orphan the uploaded object.
        try {
          await deleteObject(objectKey);
          await db
            .update(studioVedObjectAttempts)
            .set({ sweptAt: new Date() })
            .where(eq(studioVedObjectAttempts.objectKey, objectKey));
        } catch (cleanupError) {
          console.error(`lease-lost cleanup of ${objectKey} deferred to the sweeper:`, cleanupError);
        }
      } else {
        // Unknown commit outcome: retain; the object-attempt sweeper
        // resolves the manifest against durable job/run state (HIS v9
        // point 7), and the run-lifetime sweeper reaps the run row if
        // it never settles.
        console.error(`publish tx outcome unknown; manifest retained for the object-attempt sweeper:`, error);
      }

      throw error;
    }

    if (!committed) return;
  } finally {
    await reserveGuard.stop();
    clearInterval(heartbeatTimer);
    clearInterval(cancelTimer);
    stopIo();
    await context?.close().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve())); // awaited (review point 6)
    await outputSpool.cleanup();
    await rm(profilePath, { recursive: true, force: true }); // closes OPFS, cookies and caches with the attempt
  }
}

function isFrameKind(job: JobRow): boolean {
  return job.kind === "frame";
}

async function failOrRetry(job: JobRow, claimToken: string, message: string): Promise<void> {
  const retryable = job.attempts < job.maxAttempts;
  await settleJob(job.id, claimToken, {
    status: retryable ? "queued" : "failed",
    errorCode: retryable ? "retry" : "render_failed",
    errorMessage: message.slice(0, 2000),
  });
}

// --- spool lifetime lock (HIS arch D - rev2) ----------------------------------------
//
// The v14 mkdir+heartbeat+rename-CAS spool lock was REJECTED, and an env
// marker plus an independent probe is NOT ownership: it proves only that
// SOME process holds the path. Ownership here is INHERITANCE:
//
//   - The launcher wrapper (ved-render-worker-flock.sh) is the enforced
//     entrypoint. It opens the STABLE lock inode (never unlinked, never
//     renamed) on a fixed inheritable descriptor (fd 9) and acquires an
//     exclusive flock(2) on that open file description BEFORE this worker
//     exists; an acquisition failure aborts before any cleanup can run.
//   - This worker inherits fd 9 - the SAME open file description that
//     holds the lock. flock(2) locks release only when the LAST
//     descriptor of the open file description closes, so the lock covers
//     exactly this worker's lifetime and the kernel releases it on ANY
//     death. No TTL, heartbeat, staleness window, PID check, or rename
//     CAS anywhere.
//   - Verification below proves the inherited descriptor IS the stable
//     lock inode (fstat vs stat dev+inode) and that the lock on it is
//     actually contended; the worker never closes fd 9.
//   - Leak containment: Node child_process spawns inherit no descriptors
//     beyond stdio unless explicitly mapped, so Chromium/ffmpeg children
//     never receive the lock descriptor.
//   - No JS native module anywhere; the one probe shells out to the same
//     OS `flock` utility and treats ONLY exit status 1 as "held" -
//     success means the lock was lost, anything else is an operational
//     error. Both abort before the destructive sweep.

function verifyInheritedSpoolLock(spoolDir: string): void {
  if (process.env.VED_SPOOL_LOCK_HELD !== "1") {
    throw new Error(
      "VED spool lock not held: launch through ved-render-worker-flock.sh (one lifetime-held flock per mount)",
    );
  }

  const fd = Number.parseInt(process.env.VED_SPOOL_LOCK_FD ?? "", 10);
  if (!Number.isInteger(fd) || fd < 3) {
    throw new Error("VED spool lock descriptor missing or invalid; the wrapper contract requires VED_SPOOL_LOCK_FD");
  }

  const lockFile = process.env.VED_SPOOL_LOCK_FILE ?? join(spoolDir, ".ved-worker.lock");
  // Descriptor/path identity (HIS arch D rev2): the INHERITED descriptor
  // must resolve to the SAME inode as the stable lock path. fstat/stat
  // failures are operational errors and abort.
  let fdStat: ReturnType<typeof fstatSync>;
  let pathStat: ReturnType<typeof statSync>;
  try {
    fdStat = fstatSync(fd);
    pathStat = statSync(lockFile);
  } catch (error) {
    throw new Error(
      `VED spool lock verification failed operationally: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!fdStat.isFile() || fdStat.dev !== pathStat.dev || fdStat.ino !== pathStat.ino) {
    throw new Error("VED spool lock descriptor is not the stable lock inode (dev/inode mismatch); refusing to run");
  }

  // Two proofs, BOTH required (HIS arch D rev3). Neither alone suffices:
  // same-inode is not same-open-file-description, and a failed fresh
  // probe only proves SOME holder exists.
  //
  // (1) FRESH-description probe MUST fail with contention: someone holds
  //     an exclusive flock on the stable inode. flock(1) --nonblock uses
  //     exit status 1 exactly for lock contention; exit 0 means the lock
  //     is free (lost); anything else is an operational error.
  try {
    if (process.platform === "darwin") {
      execFileSync(
        "python3",
        [
          "-c",
          "import fcntl,os,sys\nfd=os.open(sys.argv[1],os.O_RDWR)\ntry: fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)\nexcept BlockingIOError: sys.exit(1)\nexcept OSError: sys.exit(2)",
          lockFile,
        ],
        { stdio: "ignore" },
      );
    } else {
      execFileSync("flock", ["--exclusive", "--nonblock", lockFile, "true"], { stdio: "ignore" });
    }

    throw new Error("VED spool lock is not actually held on the stable inode; refusing to run unlocked");
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status !== 1) {
      throw new Error(
        `VED spool lock contention probe failed operationally (status ${String(status)}); refusing to run`,
      );
    }
  }

  // (2) REASSERTION on the INHERITED descriptor itself (HIS arch D rev3):
  //     Linux flock locks attach to the OPEN FILE DESCRIPTION. A fork-
  //     inherited duplicate of the wrapper's owning descriptor refers to
  //     the SAME lock, so a non-blocking exclusive re-lock through it
  //     succeeds immediately; an independently opened descriptor to the
  //     same inode CONFLICTS with the live lock and fails. A worker
  //     started bare (no inheritance) therefore cannot pass.
  //     Mechanism: util-linux flock(1) supports descriptor form
  //     `flock [options] <fd>`; Node maps the parent's descriptor into
  //     the helper's EXACT fd slot via the stdio array (index = child
  //     fd, integer entry = parent fd to duplicate). The helper only
  //     acquires/reasserts - it never unlocks, and its exit closes only
  //     its own duplicate; THIS worker keeps its descriptor open for its
  //     whole lifetime, preserving the lifetime lock.
  {
    const stdio: Array<"ignore" | number> = ["ignore", "ignore", "ignore"];
    while (stdio.length < fd) stdio.push("ignore");
    stdio.push(fd); // child fd <fd> is a duplicate of THIS worker's lock descriptor
    const reassert =
      process.platform === "darwin"
        ? spawnSync(
            "python3",
            ["-c", "import fcntl,sys;fcntl.flock(int(sys.argv[1]),fcntl.LOCK_EX|fcntl.LOCK_NB)", String(fd)],
            {
              stdio: stdio as never,
            },
          )
        : spawnSync("flock", ["--exclusive", "--nonblock", String(fd)], {
            stdio: stdio as never,
          });
    if (reassert.error) {
      throw new Error(`VED spool lock reassertion failed operationally: ${reassert.error.message}`);
    }

    if (reassert.status !== 0) {
      throw new Error(
        `VED spool lock descriptor is not the owning open-file-description (reassert status ${String(reassert.status)}); refusing to run`,
      );
    }
  }
}

// --- main loop -------------------------------------------------------------------

let stopping = false;
let inFlight: Promise<void> | null = null;

async function main(): Promise<void> {
  if (!ENABLED) {
    console.info("ved-render worker idle: STUDIO_VED_RENDER_ENABLED is not 1.");
    setInterval(() => {}, 60_000);
    return;
  }

  await assertVedIncrementalSchemaReady(db);
  console.info(`ved-render worker ${WORKER_ID}: starting (concurrency 1).`);

  // The service uses an exclusive, size-limited disk mount. No other
  // replica may share it. Remove prior process crash leftovers before claim.

  // Exclusive ownership BEFORE any destructive cleanup (HIS arch D rev2):
  // the wrapper holds the lifetime flock on the stable lock inode via the
  // descriptor this process INHERITED. Verification proves descriptor ==
  // stable inode and the lock is contended; the descriptor is never
  // closed in-process, so the kernel releases the lock exactly with this
  // worker's death. Any verification failure aborts BEFORE the sweep.
  verifyInheritedSpoolLock(SPOOL_DIR);
  await prepareSpoolRoot(SPOOL_DIR);
  await checkSpoolSpace(SPOOL_DIR, VED_SPOOL_ADMISSION_BYTES);
  // Preserve unknown and prior-attempt files. Prefix alone is not ownership.

  const sweepTimer = setInterval(
    () =>
      void (async () => {
        await sweepOrphans().catch((e) => console.error("orphan sweep failed:", e));
        await sweepVedRunRecovery().catch((e) => console.error("run-lifetime sweep failed:", e));
        await sweepObjectAttempts().catch((e) => console.error("object-attempt sweep failed:", e));
      })(),
    ORPHAN_SWEEP_MS,
  );
  sweepTimer.unref?.();

  while (!stopping) {
    let claimed: ClaimedJob | null = null;
    try {
      await checkSpoolSpace(SPOOL_DIR, VED_SPOOL_ADMISSION_BYTES);
      claimed = await claimNextJob();
    } catch (error) {
      console.error(
        "VED claim blocked: verify owned spool, available space and preserved leftovers; no automatic deletion:",
        error,
      );
    }

    if (!claimed) {
      await new Promise((r) => setTimeout(r, CLAIM_POLL_MS));
      continue;
    }

    inFlight = runJob(claimed.job, claimed.claimToken);
    try {
      await inFlight;
    } catch (error) {
      console.error(`job ${claimed.job.id} crashed:`, error);
      await failOrRetry(claimed.job, claimed.claimToken, error instanceof Error ? error.message : String(error)).catch(
        () => {},
      );
    } finally {
      inFlight = null;
    }
  }

  // Drain path is handled by shutdown(); reaching here means a signal
  // arrived between jobs.
  clearInterval(sweepTimer);
}

/** Real drain (review point 6): stop claiming, let the in-flight job run to
 *  its fenced settle, close the browser, THEN exit. A hard kill still falls
 *  back to orphan recovery via the lease expiry. */
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.info(`ved-render worker: ${signal}; draining (claiming stopped, in-flight job runs to settle).`);
  if (inFlight) await inFlight.catch(() => {});
  // No lock release here: the wrapper's flock outlives and dies with the
  // process; the kernel handles release in every exit path.
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));

process.on("SIGINT", () => void shutdown("SIGINT"));

void main().catch((error) => {
  console.error("ved-render worker fatal:", error);
  process.exit(1);
});
