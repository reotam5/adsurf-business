// VED font retention sweep (HIS arch B + v15/v16 corrections, cleanup-runner
// unit). Three duties, all conservative AND fenced (HIS v16 group 3):
// 1. JOB-PIN release: a job's font lease lives exactly as long as its
//    retained replay guarantee - the job is TERMINAL and its output is gone
//    (expired/stale/never published), because the house output retention
//    contract already invalidated that render's result. A user retry
//    enqueues a NEW job with fresh pins. Job rows/history are untouched.
// 2. TOMBSTONE retry: content rows tombstoned by the guarded delete route
//    whose object deletion failed or was never attempted are retried here.
//    Object deletion AND row purge happen in ONE transaction holding the
//    SAME per-user advisory lock acquire/revival/delete hold, after
//    re-reading the row FOR UPDATE inside that lock - a concurrent revival
//    either wins first (we re-read state='active' or a re-keyed object and
//    skip) or loses (its conditional update matches nothing). The row is
//    purged ONLY after the S3 delete confirms (HIS v17 defect 3): until
//    then the tombstoned row keeps charging the owner's quota, so a failed
//    deletion never drops stored bytes from the accounting.
// 3. ORPHAN reconciler: an object under studio-ved-fonts/ is deleted ONLY
//    when (a) no content row references its key, (b) the acquire-attempt
//    manifest has NO pending row for the key, and (c) the check ran while
//    holding the key owner's advisory lock, which blocks until any live
//    acquire/copy transaction for that owner has settled. Age is a
//    candidate filter, never the fence. A separate fenced pass settles
//    STUCK pending attempts (owner lock acquired => no live transaction can
//    still commit a reference) so a crashed acquire cannot pin its key
//    forever.
import { sql } from "drizzle-orm";
import { ListObjectsV2Command, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { db } from "../db/index.js";
import { studioStorage } from "./storage.js";

const ORPHAN_GRACE_MS = 60 * 60 * 1000;
const ATTEMPT_STUCK_MS = 6 * 60 * 60 * 1000; // far beyond any transaction lifetime

export async function sweepVedFontPinRetention(): Promise<void> {
  await db.execute(sql`
    DELETE FROM studio_ved_font_job_pins p
    USING studio_ved_render_jobs j
    LEFT JOIN studio_assets a ON a.id = j.output_asset_id
    WHERE p.job_id = j.id
      AND j.status IN ('succeeded', 'failed', 'canceled')
      AND (
        j.output_asset_id IS NULL
        OR a.id IS NULL
        OR a.stale
        OR (a.expires_at IS NOT NULL AND a.expires_at <= now())
      )`);

  const st = studioStorage();

  // 2. Tombstoned content: fenced retry with CONFIRMED-DELETION ACCOUNTING
  //    (HIS v17 defect 3). computeUserStorageUsage counts content rows in
  //    EVERY state, so the tombstoned row must SURVIVE - and keep charging
  //    the owner's quota - until the object deletion has actually
  //    succeeded. The whole unit (lock, FOR UPDATE re-read, S3 delete, row
  //    purge) runs in ONE owner-locked transaction: object deletion is
  //    covered by the held ownership fencing (a concurrent revival either
  //    wins first - the re-read sees state='active'/a re-keyed object and
  //    we skip - or loses), and a failed/ambiguous S3 delete rolls the
  //    purge back so the row keeps charging and the next sweep retries the
  //    (idempotent) delete. S3 latency inside the lock is the accepted
  //    price of the accounting contract; the candidate list is capped.
  const tombstoned: Array<{ id: string; user_id: string; object_key: string }> = (await db.execute(sql`
    SELECT id, user_id, object_key FROM studio_ved_font_contents
    WHERE state = 'tombstoned'
    ORDER BY created_at ASC
    LIMIT 100`)) as any;
  for (const row of Array.isArray(tombstoned) ? tombstoned : ((tombstoned as any)?.rows ?? [])) {
    if (!st) break;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${row.user_id}))`);
        const cur: any = await tx.execute(sql`
          SELECT state, object_key FROM studio_ved_font_contents
          WHERE id = ${row.id} FOR UPDATE`);
        const curRow = (Array.isArray(cur) ? cur[0] : cur?.rows?.[0]) as
          { state: string; object_key: string } | undefined;
        if (!curRow || curRow.state !== "tombstoned" || curRow.object_key !== row.object_key) {
          return; // revived or re-keyed under the same lock: leave it alone
        }

        // Delete the object FIRST, inside the fencing. S3 delete is
        // idempotent; a throw (including an ambiguous transport failure
        // after a successful server-side delete) aborts the transaction,
        // the row keeps charging usage, and the next sweep retries.
        await st.s3.send(new DeleteObjectCommand({ Bucket: st.bucket, Key: row.object_key }));
        // Purge ONLY after the delete confirmed - from here on the bytes
        // are gone, so dropping the charged row preserves quota truth.
        await tx.execute(sql`DELETE FROM studio_ved_font_contents WHERE id = ${row.id}`);
      });
    } catch {
      continue; // lock/DB/S3 failure: row survives and keeps charging; retry next sweep
    }
  }

  // 3a. Stuck-attempt settlement: a pending attempt older than
  //     ATTEMPT_STUCK_MS whose owner lock we can take cannot be committed
  //     later (any live acquire transaction for that owner HOLDS the lock;
  //     acquiring it here proves none is live). Flip it aborted so the key
  //     becomes sweepable; a referenced key is skipped anyway.
  const stuck: Array<{ attempt_id: string; user_id: string; object_key: string }> = (await db.execute(sql`
    SELECT attempt_id, user_id, object_key FROM studio_ved_font_acquire_attempts
    WHERE status = 'pending' AND created_at < now() - interval '6 hours'
    LIMIT 100`)) as any;
  for (const att of Array.isArray(stuck) ? stuck : ((stuck as any)?.rows ?? [])) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${att.user_id}))`);
        const ref: any = await tx.execute(sql`
          SELECT id FROM studio_ved_font_contents WHERE object_key = ${att.object_key} LIMIT 1`);
        const refHit = Array.isArray(ref) ? ref[0] : ref?.rows?.[0];
        if (refHit) {
          // The object DID get referenced (ambiguous commit that later
          // settled): mark committed, never sweep the key.
          await tx.execute(sql`
            UPDATE studio_ved_font_acquire_attempts
            SET status = 'committed', settled_at = now()
            WHERE attempt_id = ${att.attempt_id} AND status = 'pending'`);
          return;
        }

        await tx.execute(sql`
          UPDATE studio_ved_font_acquire_attempts
          SET status = 'aborted', settled_at = now()
          WHERE attempt_id = ${att.attempt_id} AND status = 'pending'`);
      });
    } catch {
      /* next sweep retries */
    }
  }

  // 3b. Staging orphans older than one hour (bounded listing per sweep).
  if (st) {
    try {
      let token: string | undefined;
      let pages = 0;
      const MAX_PAGES_PER_SWEEP = 25; // bounded listing: 5000 candidates per sweep; the next scheduled run continues
      do {
        pages++;
        const page = await st.s3.send(
          new ListObjectsV2Command({
            Bucket: st.bucket,
            Prefix: "studio-ved-fonts/",
            MaxKeys: 200,
            ContinuationToken: token,
          }),
        );
        for (const obj of page.Contents ?? []) {
          const key = obj.Key ?? "";
          // Age is ONLY a candidate filter: an in-flight attempt writes its
          // key before its commit, so fresh objects are never inspected.
          if (obj.LastModified && Date.now() - obj.LastModified.getTime() < ORPHAN_GRACE_MS) continue;
          // Key shape studio-ved-fonts/<userId>/(f|copies)/<id>.woff2: the
          // owner segment selects the fencing lock.
          const seg = key.split("/");
          const ownerId = seg.length >= 4 ? seg[1] : "";
          if (!ownerId) continue;
          try {
            await db.transaction(async (tx) => {
              // Blocks until any live acquire/copy transaction for this
              // owner settles - a long/stalled transaction can therefore
              // never commit a reference AFTER our check.
              await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ownerId}))`);
              const ref: any = await tx.execute(sql`
                SELECT id FROM studio_ved_font_contents WHERE object_key = ${key} LIMIT 1`);
              const refHit = Array.isArray(ref) ? ref[0] : ref?.rows?.[0];
              if (refHit) return;
              const pending: any = await tx.execute(sql`
                SELECT attempt_id FROM studio_ved_font_acquire_attempts
                WHERE object_key = ${key} AND status = 'pending' LIMIT 1`);
              const pendingHit = Array.isArray(pending) ? pending[0] : pending?.rows?.[0];
              if (pendingHit) return; // attempt state unresolved: never delete
              // Object deletion inside the lock: S3 delete is idempotent,
              // and no new reference can commit while we hold the lock.
              // If the DB commit afterwards failed there is nothing to roll
              // back - no row was written.
              await st.s3.send(new DeleteObjectCommand({ Bucket: st.bucket, Key: key })).catch(() => {});
            });
          } catch {
            /* lock failure: next sweep retries */
          }
        }

        token = page.IsTruncated && pages < MAX_PAGES_PER_SWEEP ? page.NextContinuationToken : undefined;
      } while (token);
    } catch {
      /* listing is best-effort; next sweep retries */
    }
  }
}
