import {
  ensureAccountDeletionFenceSchema,
  assertAccountDeletionTimezone,
} from "../node-billing/account-deletion-fence.js";
import { assertVedIncrementalSchemaReady } from "./ved-schema-readiness.js";
// VED mutation prerequisite. Call before entitlement, asset/workflow/job locks.
// The user row survives purge, so its FK alone cannot prevent stale writes.
import { sql } from "drizzle-orm";
import { StudioError } from "./types.js";
export async function fenceVedAccountMutation(tx: any, userId: string): Promise<void> {
  await ensureAccountDeletionFenceSchema();
  await assertAccountDeletionTimezone(tx);
  await assertVedIncrementalSchemaReady(tx);
  const owner = await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR KEY SHARE`);
  if (!owner[0]) throw new StudioError(404, "account_not_found", "アカウントが見つかりません。");
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'),hashtext(${userId}))`);
  const rows = await tx.execute(sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${userId}`);
  if (rows[0]?.state === "deleting")
    throw new StudioError(409, "account_deleting", "アカウント削除の処理中のため、この操作は現在利用できません。");
  if (rows[0]?.state === "done")
    throw new StudioError(409, "account_already_deleted", "このアカウントは既に削除されています。");
}
