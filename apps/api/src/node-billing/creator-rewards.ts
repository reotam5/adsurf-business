import { BillingError } from "./errors.js";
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
import { eq, sql } from "drizzle-orm";
import { studioCreatorUsageRewards } from "../db/node-billing-schema.js";
import { usageRewardAmountMicros } from "./reward-basis.js";

export const USAGE_REWARD_BPS = 1000; // 10% of the consumed-credit reward basis

// Accrue inside the settlement transaction (same tx = atomic with the charge).
// Self-use, non-opted-in workflows and zero-charge runs never accrue.
//
// Attribution anchor protocol (migration
// 20261115-account-deletion-v1): lineage is read ONLY from
// studio_workflow_attribution_anchors, never from live studio_workflows rows,
// so deleting a copy or an origin can never erase attribution mid-settlement
// and the copied_from self-FK's SET NULL can no longer sever a chain.
// Resolution precedence is preserved from the reviewed walk: the run's
// non-null entitlement id wins outright (PAID imports); otherwise walk
// IMMEDIATE source edges - intermediate entitlement ids are NOT consulted -
// to the true root, so a free copy of an opted-in workflow still accrues to
// the original workflow and its owner, never to an intermediate copier.
// The root of a same-owner duplicate chain is the owner's own origin, so
// owner == payer and the self-use guard below skips it.
// A missing anchor, a cycle, or an exhausted bound is UNRESOLVED: it throws a
// retryable error and the settlement stays reconcilable - it is NEVER
// silently treated as no_creator.
export type AttributionAnchorRow = {
  workflow_id: string;
  owner_id: string;
  source_workflow_id: string | null;
  entitlement_workflow_id: string | null;
  usage_reward: boolean;
};

export const ANCHOR_WALK_BOUND = 256;

// Pure resolution over anchor rows so golden fixtures can pin the semantics
// (see attribution-anchors-test.ts). Returns the root anchor, or null when
// the lineage is UNRESOLVED (missing anchor, cycle, or bound exhausted).
export async function resolveAttributionRoot(
  read: (id: string) => Promise<AttributionAnchorRow | null>,
  workflowId: string,
): Promise<AttributionAnchorRow | null> {
  const start = await read(workflowId);
  if (!start) return null;
  // The run's non-null entitlement id wins outright.
  if (start.entitlement_workflow_id) return read(start.entitlement_workflow_id);
  // Otherwise walk immediate source edges; an intermediate row's own
  // entitlement id is NOT consulted (draft precedence rule).
  let root = start;
  const seen = new Set<string>([workflowId]);
  let cursor = start.source_workflow_id;
  let hops = 0;
  while (cursor && hops < ANCHOR_WALK_BOUND) {
    if (seen.has(cursor)) return null;
    seen.add(cursor);
    hops++;
    const anchor = await read(cursor);
    if (!anchor) return null;
    root = anchor;
    cursor = anchor.source_workflow_id;
  }

  return cursor ? null : root;
}

export async function accrueUsageReward(
  tx: any,
  input: { ticketId: string; payerId: string; workflowId: string | null; creditsCharged: number },
): Promise<void> {
  if (!input.workflowId || input.creditsCharged <= 0) return;
  const readAnchor = async (id: string): Promise<AttributionAnchorRow | null> => {
    const rows = await tx.execute(
      sql`SELECT workflow_id,owner_id,source_workflow_id,entitlement_workflow_id,usage_reward FROM studio_workflow_attribution_anchors WHERE workflow_id=${id}::uuid`,
    );
    return (rows[0] as AttributionAnchorRow | undefined) ?? null;
  };
  const root = await resolveAttributionRoot(readAnchor, input.workflowId);
  if (!root)
    throw new BillingError(
      "reward_attribution_unresolved",
      "報酬の帰属を確認できないため、精算は完了していません。",
      503,
    );
  const originalId = String(root.workflow_id);
  const origin = { ownerId: String(root.owner_id), usageReward: root.usage_reward === true };
  if (!origin.usageReward || origin.ownerId === input.payerId) return;
  // Accrual never stops at deletion: the scrubbed user row, anchors and
  // balances persist, and purge writes nothing to creator reward/balance/
  // payout rows, so settlement during and after deletion accrues to the
  // retained creator. No deletion fence is taken here: settlement is fully
  // serialized by the payer lock and never races purge.
  // Retry of an earned ticket is immutable, even after an admin rate edit.
  const prior = await tx
    .select({ id: studioCreatorUsageRewards.id })
    .from(studioCreatorUsageRewards)
    .where(eq(studioCreatorUsageRewards.ticketId, input.ticketId));
  if (prior.length) return;
  const amountMicros = await usageRewardAmountMicros(tx, input.ticketId, input.creditsCharged);
  await tx
    .insert(studioCreatorUsageRewards)
    .values({
      creatorId: origin.ownerId,
      ticketId: input.ticketId,
      workflowId: originalId,
      creditsCharged: input.creditsCharged,
      amountUsdMicros: amountMicros,
    })
    .onConflictDoNothing();
}
