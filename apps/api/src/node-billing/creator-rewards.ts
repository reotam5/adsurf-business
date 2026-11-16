// Creator usage-reward policy - the ONLY place the rate is defined.
// User-approved 2026-11-07 (iMessage phonemsg-01M6VYQ45KWNA9M7B9W8HHC6JV): 10% of the
// consumed-credit reward basis, funded by AdSurf's share (never a consumer surcharge).
// The rate stays configurable through the existing admin usage_reward_bps control with
// per-ticket snapshots in studio_admin_reward_snapshots (re-confirmed by the user
// 2026-11-14, phonemsg-01M7ET60N7GSGGR1734G0EZETN); past rows keep historical amounts.
// The USD value of a consumed credit is the canonical minimum per-credit price across
// all plans (incl. annual) and packs - see reward-basis.ts (owner-settled 2026-11-14,
// phonemsg-01M7ET4BP0ZMATD59YC0719Q2D). A missing/unreadable basis THROWS, so the
// settlement transaction fails loudly and the ticket stays unsettled: no silent zero
// accrual, no lost entitlement.
// INTERNAL POLICY: this rate and any cost/margin math must never appear in public UI,
// public API payloads, or docs.
import { eq } from "drizzle-orm";
import { studioCreatorUsageRewards } from "../db/node-billing-schema.js";
import { studioWorkflows } from "../db/node-studio-schema.js";
import { usageRewardAmountMicros } from "./reward-basis.js";

export const USAGE_REWARD_BPS = 1000; // 10% of the consumed-credit reward basis

// Accrue inside the settlement transaction (same tx = atomic with the charge).
// Self-use, non-opted-in workflows and zero-charge runs never accrue. Attribution:
// PAID imports point at the original via entitlementWorkflowId. FREE copies carry no
// entitlement (a copy only gets one when the source requires purchase), so a free copy
// attributes through its copiedFromId lineage instead - otherwise the only shape a
// usage-reward workflow can have (opting in clears the price) would never accrue.
// copiedFromId names the IMMEDIATE source, so a copy of a copy chains one hop per copy;
// walk the chain to its root (bounded, cycle-safe) so every downstream run accrues to
// the original workflow and its owner, never to an intermediate copier. The root of a
// same-owner duplicate chain is the owner's own origin, so owner == payer and the
// self-use guard below skips it.
export async function accrueUsageReward(tx: any, input: { ticketId: string; payerId: string; workflowId: string | null; creditsCharged: number }): Promise<void> {
  if (!input.workflowId || input.creditsCharged <= 0) return;
  const [run] = await tx.select({ entitlementWorkflowId: studioWorkflows.entitlementWorkflowId, copiedFromId: studioWorkflows.copiedFromId }).from(studioWorkflows).where(eq(studioWorkflows.id, input.workflowId));
  if (!run) return;
  let originalId = run.entitlementWorkflowId ?? input.workflowId;
  if (!run.entitlementWorkflowId && run.copiedFromId) {
    const seen = new Set<string>([input.workflowId]);
    let cursor: string | null = run.copiedFromId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      originalId = cursor;
      const [next] = await tx.select({ copiedFromId: studioWorkflows.copiedFromId }).from(studioWorkflows).where(eq(studioWorkflows.id, cursor));
      cursor = next?.copiedFromId ?? null;
    }
  }
  const [origin] = await tx.select({ ownerId: studioWorkflows.ownerId, usageReward: studioWorkflows.usageReward }).from(studioWorkflows).where(eq(studioWorkflows.id, originalId));
  if (!origin || !origin.usageReward || origin.ownerId === input.payerId) return;
  // Retry of an earned ticket is immutable, even after an admin rate edit.
  const prior=await tx.select({id:studioCreatorUsageRewards.id}).from(studioCreatorUsageRewards).where(eq(studioCreatorUsageRewards.ticketId,input.ticketId));
  if(prior.length)return;
  const amountMicros=await usageRewardAmountMicros(tx,input.ticketId,input.creditsCharged);
  await tx.insert(studioCreatorUsageRewards).values({
    creatorId: origin.ownerId, ticketId: input.ticketId, workflowId: originalId,
    creditsCharged: input.creditsCharged, amountUsdMicros: amountMicros,
  }).onConflictDoNothing();
}
