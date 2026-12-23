// Shared admin/moderation functions - the SAME logic both interfaces call.
// Bodies MOVED verbatim from the CURRENT regular routes.ts (SHA ff106c4d,
// 1558 tree): GET /api/studio/admin/reports, POST
// /api/studio/admin/workflows/:id/unpublish, POST /api/studio/admin/users/:id/suspend.
// requireAdmin stays INSIDE each shared function (one policy source): the
// adapters pass the authenticated principal, the function enforces admin.
// requireUser/requireAdmin -> user param + requireAdmin(user); billing ->
// deps.billing; saleCap() -> saleCapOf(deps). compose-alerts stays HTTP-only
// (operator queue; not in the MCP surface).
import { desc, eq, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioReports, studioUserSuspensions, studioWorkflows } from "../../db/node-studio-schema.js";
import { users } from "../../db/schema.js";
import { loadWorkflow, requireAdmin, toWorkflowRestricted, type SessionUser } from "../access.js";
import { StudioError } from "../types.js";
import type { StudioAppDeps } from "./deps.js";
import { saleCapOf } from "./workflows.js";

// GET /api/studio/admin/reports
export async function listReports(user: SessionUser, _deps: StudioAppDeps) {
  requireAdmin(user);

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
}

// POST /api/studio/admin/workflows/:id/unpublish
export async function unpublishWorkflow(user: SessionUser, deps: StudioAppDeps, id: string) {
  requireAdmin(user);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const [row] = await db
    .update(studioWorkflows)
    .set({ status: "suspended", updatedAt: new Date() })
    .where(eq(studioWorkflows.id, workflow.id))
    .returning();
  return { workflow: { ...toWorkflowRestricted(row, saleCapOf(deps)), status: row.status } };
}

// POST /api/studio/admin/users/:id/suspend
export async function suspendUser(user: SessionUser, _deps: StudioAppDeps, id: string, body: { reason?: unknown }) {
  requireAdmin(user);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 500)
    throw new StudioError(400, "invalid_request", "停止理由を500文字以内で入力してください。");
  const targetId = String(id);
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!target) throw new StudioError(404, "not_found", "ユーザーが見つかりません。");
  await db.transaction(async (tx) => {
    // Same user-first lock as save/admission. No workflow lock is taken.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${targetId}))`);
    await tx
      .insert(studioUserSuspensions)
      .values({ userId: targetId, reason, suspendedBy: user.id })
      .onConflictDoUpdate({ target: studioUserSuspensions.userId, set: { reason, suspendedBy: user.id } });
  });
  const [suspension] = await db
    .select()
    .from(studioUserSuspensions)
    .where(eq(studioUserSuspensions.userId, targetId))
    .limit(1);
  return {
    suspension: { userId: suspension.userId, reason: suspension.reason, createdAt: suspension.createdAt.toISOString() },
  };
}
