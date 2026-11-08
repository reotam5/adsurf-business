// Creator usage-reward policy - the ONLY place the rate is defined.
// User-approved 2026-11-07 (iMessage phonemsg-01M6VYQ45KWNA9M7B9W8HHC6JV): 10% of the
// nominal consumed-credit value, funded by AdSurf's share (never a consumer surcharge).
// To adjust the rate later, change USAGE_REWARD_BPS here; accrual reads it at settle
// time, so past rows keep their historical amounts.
// INTERNAL POLICY: this rate and any cost/margin math must never appear in public UI,
// public API payloads, or docs.
import { eq } from "drizzle-orm";
import { studioCreatorUsageRewards } from "../db/node-billing-schema.js";
import { studioWorkflows } from "../db/node-studio-schema.js";
import { CREDIT_YEN } from "./catalog.js";

export const USAGE_REWARD_BPS = 1000; // 10% of nominal consumed-credit value
// Tenths of a yen per consumed app credit: 7 JPY * 10 * 10% = 7 tenths (0.7 JPY).
export const USAGE_REWARD_TENTHS_PER_CREDIT = Math.round(CREDIT_YEN * 10 * (USAGE_REWARD_BPS / 10000));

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
  await tx.insert(studioCreatorUsageRewards).values({
    creatorId: origin.ownerId, ticketId: input.ticketId, workflowId: originalId,
    creditsCharged: input.creditsCharged, amountTenthsJpy: input.creditsCharged * USAGE_REWARD_TENTHS_PER_CREDIT,
  }).onConflictDoNothing();
}
