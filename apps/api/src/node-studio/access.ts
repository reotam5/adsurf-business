import{publicationFingerprint}from"./marketplace-publications.js";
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
import { StudioError, type StudioGraph, type WorkflowFull, type WorkflowRestricted, type WorkflowSale } from "./types.js";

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
const adminEmails = new Set((process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
export function isAdminUser(user: SessionUser | null): boolean {
  return !!user && adminEmails.has(String(user.email ?? "").trim().toLowerCase());
}
export function requireAdmin(user: SessionUser): void {
  if (!isAdminUser(user)) throw new StudioError(403, "forbidden", "管理者権限がありません。");
}

export async function isSuspended(userId: string): Promise<boolean> {
  const [row] = await db.select({ userId: studioUserSuspensions.userId }).from(studioUserSuspensions).where(eq(studioUserSuspensions.userId, userId)).limit(1);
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
    const [row] = await db.update(studioWorkflows).set({ shareId: candidate })
      .where(and(eq(studioWorkflows.id, workflow.id), isNull(studioWorkflows.shareId)))
      .returning({ shareId: studioWorkflows.shareId });
    if (row?.shareId) return row.shareId;
    const [existing] = await db.select({ shareId: studioWorkflows.shareId }).from(studioWorkflows).where(eq(studioWorkflows.id, workflow.id)).limit(1);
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
  return row ? { id: row.id, ownerId: row.ownerId, priceCredits: row.priceCredits, visibility: row.visibility, status: row.status } : null;
}

export type AccessLevel = "owner" | "owner_suspended" | "admin" | "granted" | "purchase_required" | "anonymous" | "none";

// No cash column is read or inferred here. This defensive contract preserves
// legacy paid access when cash facts are absent/null, and never treats a future
// positive or invalid cash price as free. A persisted cash source needs its own
// reviewed migration/DTO wiring before activation.
export function workflowRequiresPurchase(workflow: Pick<WorkflowRow, "priceCredits"> & { priceJpy?: number | null }): boolean {
  if (workflow.priceCredits > 0) return true;
  const cash = workflow.priceJpy;
  if (cash === undefined || cash === null) return false;
  return !Number.isSafeInteger(cash) || cash < 0 || cash > 0;
}

export async function accessFor(user: SessionUser | null, workflow: WorkflowRow, billing: BillingService): Promise<AccessLevel> {
  if (isAdminUser(user)) return "admin";
  if(user&&workflow.ownerId===user.id&&workflow.entitlementWorkflowId&&!(await billing.hasWorkflowPurchase(user.id,workflow.entitlementWorkflowId)))return "none"; // moderation keeps full access
  if (workflow.status !== "active") {
    // Operator takedown: owner may view but not run/copy/publish; everyone
    // else (including buyers) gets nothing.
    if (user && workflow.ownerId === user.id) return "owner_suspended";
    return "none";
  }
  if (user && workflow.ownerId === user.id) {
    return "owner";
  }
  if (workflow.visibility !== "public") return "none";
  if (!user) return "anonymous";
  if (workflowRequiresPurchase(workflow) && !(await billing.hasWorkflowPurchase(user.id, workflow.id))) return "purchase_required";
  return "granted";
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
  if (access === "purchase_required") return new StudioError(403, "purchase_required", "このワークフローは購入後に利用できます。");
  if (access === "owner_suspended") return new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  return new StudioError(403, "forbidden", "このワークフローへのアクセス権がありません。");
}

// Cash checkout capability, injected by the server adapter (node-billing owns the
// policy/env facts). Absent = not wired = purchases unavailable (fail closed).
export type SaleCapability = { enabled: boolean; note?: string | null };

// Sale DTO from persisted columns only. Cash requires an explicit price_jpy; a legacy
// credit-only price is legacy_credit (never cash-buyable, never converted); an explicit
// price_jpy of 0 is free. An invalid persisted cash value cannot be sold or called free.
export function workflowSale(row: Pick<WorkflowRow, "priceCredits" | "priceJpy">, cap?: SaleCapability | null): WorkflowSale {
  const pj = row.priceJpy;
  if (pj !== null && pj !== undefined) {
    if (!Number.isSafeInteger(pj) || pj < 0) {
      return { mode: "legacy_credit", currency: null, amountJpy: null, status: "unavailable", note: "価格情報を確認できないため購入できません。" };
    }
    if (pj === 0) return { mode: "free", currency: null, amountJpy: null, status: "unavailable" };
    const enabled = !!cap?.enabled;
    return { mode: "cash", currency: "JPY", amountJpy: pj, status: enabled ? "available" : "unavailable", ...(enabled ? {} : { note: cap?.note ?? "購入はまだ有効化されていません。" }) };
  }
  if (row.priceCredits > 0) {
    return { mode: "legacy_credit", currency: null, amountJpy: null, status: "unavailable", note: "現金価格が未設定のため購入できません。" };
  }
  return { mode: "free", currency: null, amountJpy: null, status: "unavailable" };
}

export function toWorkflowFull(row: WorkflowRow, cap?: SaleCapability | null): WorkflowFull {
  return {
    id: row.id, shareId: row.shareId ?? null, name: row.name, ownerId: row.ownerId, version: row.version,
    marketplace: {listingId:row.marketplaceListingId??null,publishedVersion:row.marketplaceVersion??null,publishedFingerprint:row.marketplaceFingerprint??null,hasUnpublishedChanges:row.marketplaceFingerprint!==publicationFingerprint(row)},
    graph: (row.graph as StudioGraph) ?? { nodes: [], edges: [] },
    visibility: row.visibility, priceCredits: row.priceCredits,
    sale: workflowSale(row, cap),
    creatorDisplayName: row.creatorDisplayName ?? null,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

// Restricted metadata: no graph, prompts, asset URLs or outputs. The public
// creator label is creatorDisplayName only (never the account's real name).
export function toWorkflowRestricted(row: WorkflowRow, cap?: SaleCapability | null): WorkflowRestricted {
  const graph = (row.graph as StudioGraph | undefined) ?? { nodes: [], edges: [] };
  return {
    id: row.id, name: row.name, creatorDisplayName: row.creatorDisplayName ?? null,
    visibility: row.visibility, priceCredits: row.priceCredits,
    sale: workflowSale(row, cap),
    nodeCount: Array.isArray(graph.nodes) ? graph.nodes.length : 0,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}
