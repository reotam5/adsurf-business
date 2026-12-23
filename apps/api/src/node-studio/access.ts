import { hasAnsweredSurvey } from "./onboarding-state.js";
import { currentAdmin } from "./admin-state.js";
import { hasAppSubscription } from "./subscription-access.js";
import { publicationFingerprint } from "./marketplace-publications.js";
// Auth/session, admin, suspension and workflow access rules for node-studio.
// Paid workflows: view/copy/run only after purchase (Reo's 2026-11-04 amendment
// to PRD sections 4/5.2). Purchase entitlement is READ through the payments
// helper (hasWorkflowPurchase); the purchase record itself is payments-owned.
//
// v2 security review fixes:
// - A suspended (operator-takedown) workflow blocks owner run/copy too; only
//   admins keep access for moderation. Owner can still VIEW their own
//   suspended workflow but cannot execute/copy/publish it.
// - lookupStudioWorkflow returns status so payments can refuse to sell a
//   suspended workflow.
// - Public DTOs never serialize users.name (private account real name); the
//   public label is creatorDisplayName, chosen explicitly at publish time.
import { and, eq, isNull } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { studioUserSuspensions, studioWorkflows } from "../db/node-studio-schema.js";
import { users } from "../db/schema.js";
import type { BillingService } from "./billing-service.js";
import {
  StudioError,
  type StudioGraph,
  type WorkflowFull,
  type WorkflowRestricted,
  type WorkflowSale,
} from "./types.js";

export type SessionUser = { id: string; email?: string | null; name?: string | null };

export type WorkflowRow = typeof studioWorkflows.$inferSelect;

export async function getSessionUser(req: any): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  return (session?.user as SessionUser | undefined) ?? null;
}

export async function requireUser(req: any): Promise<SessionUser> {
  const user = await getSessionUser(req);
  if (!user?.id) throw new StudioError(401, "unauthorized", "ログインが必要です。");
  return user;
}

// Same operator policy as the existing server (ADMIN_EMAILS env, owner default).
export function isAdminUser(user: SessionUser | null): boolean {
  return currentAdmin(user);
}

export function requireAdmin(user: SessionUser): void {
  if (!isAdminUser(user)) throw new StudioError(403, "forbidden", "管理者権限がありません。");
}

export async function isSuspended(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: studioUserSuspensions.userId })
    .from(studioUserSuspensions)
    .where(eq(studioUserSuspensions.userId, userId))
    .limit(1);
  return !!row;
}

export async function requireNotSuspended(userId: string): Promise<void> {
  if (await isSuspended(userId)) throw new StudioError(403, "account_suspended", "このアカウントは停止されています。");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Short public share alias (user 2026-11-08: "share url shorter, uuid too long").
// 10 base62 chars from a CSPRNG (~59.5 bits); the unique index plus mint retry
// makes a collision unpersistable. Resolution stays behind the SAME access gates
// as the UUID path - an alias never widens an audience.
const SHARE_ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SHARE_ID_RE = /^[0-9A-Za-z]{10}$/;

function newShareId(): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += SHARE_ID_ALPHABET[randomInt(SHARE_ID_ALPHABET.length)];
  return s;
}

// Mint once, lazily (publish + owner GET). Concurrent mints converge on the
// first winner; a lost race re-reads the persisted winner.
export async function ensureShareId(workflow: WorkflowRow): Promise<string> {
  if (workflow.shareId) return workflow.shareId;
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = newShareId();
    const [row] = await db
      .update(studioWorkflows)
      .set({ shareId: candidate })
      .where(and(eq(studioWorkflows.id, workflow.id), isNull(studioWorkflows.shareId)))
      .returning({ shareId: studioWorkflows.shareId });
    if (row?.shareId) return row.shareId;
    const [existing] = await db
      .select({ shareId: studioWorkflows.shareId })
      .from(studioWorkflows)
      .where(eq(studioWorkflows.id, workflow.id))
      .limit(1);
    if (existing?.shareId) return existing.shareId;
  }

  throw new StudioError(500, "internal", "共有IDを発行できませんでした。");
}

export async function loadWorkflow(id: string): Promise<WorkflowRow | null> {
  const key = String(id ?? "");
  if (UUID_RE.test(key)) {
    const [row] = await db.select().from(studioWorkflows).where(eq(studioWorkflows.id, key)).limit(1);
    return row ?? null;
  }

  if (SHARE_ID_RE.test(key)) {
    const [row] = await db.select().from(studioWorkflows).where(eq(studioWorkflows.shareId, key)).limit(1);
    return row ?? null;
  }

  return null;
}

// Injected into node-billing by the lead as deps.lookupWorkflow. Includes
// status so payments can refuse purchases of suspended workflows.
export async function lookupStudioWorkflow(workflowId: string) {
  const row = await loadWorkflow(workflowId);
  return row
    ? {
        id: row.id,
        ownerId: row.ownerId,
        priceCredits: row.priceCredits,
        visibility: row.visibility,
        status: row.status,
      }
    : null;
}

export type AccessLevel =
  | "owner"
  | "owner_suspended"
  | "admin"
  | "granted"
  | "purchase_required"
  | "subscription_required"
  | "survey_required"
  | "anonymous"
  | "none";

// Current shared workflows have no purchase requirement. Existing explicit
// entitlement IDs remain enforced by the copy/asset paths independently.
export function workflowRequiresPurchase(_workflow: unknown): boolean {
  return false;
}

export async function accessFor(
  user: SessionUser | null,
  workflow: WorkflowRow,
  billing: BillingService,
): Promise<AccessLevel> {
  const owner = !!user && workflow.ownerId === user.id;
  // Check resource visibility before subscription, preserving private existence ACL.
  if (workflow.status !== "active" && !owner) return "none";
  if (!owner && workflow.visibility !== "public") return "none";
  if (user && !(await hasAnsweredSurvey(user.id))) return "survey_required";
  if (!user || !(await hasAppSubscription(billing, user.id))) return "subscription_required";
  if (workflow.status !== "active") return "owner_suspended";
  return owner ? "owner" : "granted";
}

// Execution/copy access: suspended workflows are blocked for everyone but admins.
export function canRun(access: AccessLevel): boolean {
  return access === "owner" || access === "admin" || access === "granted";
}

// Read-own access (view, edit metadata): owner keeps read access when suspended.
export function canView(access: AccessLevel): boolean {
  return canRun(access) || access === "owner_suspended";
}

// Hide existence of workflows the caller may not see at all.
export function accessError(access: AccessLevel): StudioError {
  if (access === "none") return new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (access === "survey_required")
    return new StudioError(403, "survey_required", "はじめにアンケートにご回答ください。");
  if (access === "subscription_required")
    return new StudioError(402, "subscription_required", "この機能を利用するには月額プランへの登録が必要です。");
  if (access === "purchase_required")
    return new StudioError(403, "purchase_required", "このワークフローは購入後に利用できます。");
  if (access === "owner_suspended")
    return new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  return new StudioError(403, "forbidden", "このワークフローへのアクセス権がありません。");
}

// Cash checkout capability, injected by the server adapter (node-billing owns the
// policy/env facts). Absent = not wired = purchases unavailable (fail closed).
export type SaleCapability = { enabled: boolean; note?: string | null };

// Sharing is not a workflow sale. Keep the public DTO free of retired cash prices.
export function workflowSale(_row: unknown, _cap?: SaleCapability | null): WorkflowSale {
  return { mode: "free", currency: null, status: "unavailable" };
}

export function toWorkflowFull(row: WorkflowRow, cap?: SaleCapability | null): WorkflowFull {
  return {
    id: row.id,
    shareId: row.shareId ?? null,
    name: row.name,
    ownerId: row.ownerId,
    version: row.version,
    marketplace: {
      listingId: row.marketplaceListingId ?? null,
      publishedVersion: row.marketplaceVersion ?? null,
      publishedFingerprint: row.marketplaceFingerprint ?? null,
      hasUnpublishedChanges: row.marketplaceFingerprint !== publicationFingerprint(row),
    },
    graph: (row.graph as StudioGraph) ?? { nodes: [], edges: [] },
    visibility: row.visibility,
    priceCredits: row.priceCredits,
    sale: workflowSale(row, cap),
    creatorDisplayName: row.creatorDisplayName ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Restricted metadata: no graph, prompts, asset URLs or outputs. The public
// creator label is creatorDisplayName only (never the account's real name).
export function toWorkflowRestricted(row: WorkflowRow, cap?: SaleCapability | null): WorkflowRestricted {
  const graph = (row.graph as StudioGraph | undefined) ?? { nodes: [], edges: [] };
  return {
    id: row.id,
    name: row.name,
    creatorDisplayName: row.creatorDisplayName ?? null,
    visibility: row.visibility,
    priceCredits: row.priceCredits,
    sale: workflowSale(row, cap),
    nodeCount: Array.isArray(graph.nodes) ? graph.nodes.length : 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
