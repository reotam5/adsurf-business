// Residual accounting v1.2 (HIS model + 7-point review): pure exact-micros
// planner over ONE snapshot. ALL amounts are bigint end to end; Number
// conversion happens only at the SQL boundary AFTER an exact range proof.
// No provider calls, no DB access, no estimates.

export interface RootState {
  rootPayoutId: string; // payout A whose dust d_A anchors the root
  createdAt: string; // deterministic order key (immutable)
  settledV: bigint; // V_A = SUM(settlement journal deltas for A)
  unsettledPositive: bigint; // SUM(positive legs on in-scope non-terminal payouts)
  unsettledNegative: bigint; // SUM(|negative legs| on in-scope non-terminal payouts)
  // Negative-leg reservations split by reserving payout status (view only;
  // planning uses unsettledNegative). UNKNOWN reservations are uncertain and
  // are reported separately from settled exposure (review point 4).
  reservedNegativePending: bigint;
  reservedNegativeProcessing: bigint;
  reservedNegativeUnknown: bigint;
}

export interface EligibleReward {
  rewardId: string;
  amountUsdMicros: bigint;
  historicalRootPayoutIds: string[];
}

export interface PlannerSnapshot {
  rewards: EligibleReward[];
  roots: RootState[];
  minimumUsdMicros: bigint | null;
}

export interface NegativeLeg {
  rootPayoutId: string;
  amountUsdMicros: bigint; // > 0n magnitude; stored as signed -amount
  backing: Array<{ rewardId: string; offsetUsdMicros: bigint }>; // SUM = amount
}

export interface PositiveLeg {
  rootPayoutId: string;
  amountUsdMicros: bigint;
} // > 0n

export interface PayoutPlan {
  selectedRewards: EligibleReward[];
  positiveLegs: PositiveLeg[];
  negativeLegs: NegativeLeg[];
  rawRewardMicros: bigint;
  adjustedGrossUsdMicros: bigint; // raw + positive - negative; threshold basis (F3)
}

export type PlannerFailure =
  | { kind: "payout_nothing_payable" }
  | { kind: "payout_below_minimum"; adjustedGrossUsdMicros: bigint; minimumUsdMicros: bigint }
  | { kind: "payout_amount_out_of_range" };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const byRootOrder = (a: RootState, b: RootState) =>
  a.createdAt.localeCompare(b.createdAt) || a.rootPayoutId.localeCompare(b.rootPayoutId);

/** Reservable positive credit per root (model section 3). */
export const reservablePositive = (r: RootState): bigint =>
  r.settledV - r.unsettledPositive > 0n ? r.settledV - r.unsettledPositive : 0n;

/** Reservable negative demand per root (model section 3), before backing limit. */
export const reservableNegativeDemand = (r: RootState): bigint =>
  -r.settledV - r.unsettledNegative > 0n ? -r.settledV - r.unsettledNegative : 0n;

/**
 * Deterministic negative-leg construction over a FIXED reward set with GLOBAL
 * shared backing capacity (model section 4): each reward backs at most its
 * selected amount across ALL roots; roots processed in (createdAt,id) order,
 * rewards in id order. Used identically by initial planning (full eligible
 * set) and commit revalidation (frozen selection) so results are comparable.
 */
export function replanNegativeLegs(rewards: EligibleReward[], roots: RootState[]): NegativeLeg[] {
  const sortedRewards = [...rewards].sort((a, b) => a.rewardId.localeCompare(b.rewardId));
  const sortedRoots = [...roots].sort(byRootOrder);
  const remainingCapacity = new Map<string, bigint>(sortedRewards.map((r) => [r.rewardId, r.amountUsdMicros]));
  const legs: NegativeLeg[] = [];
  for (const root of sortedRoots) {
    let demand = reservableNegativeDemand(root);
    if (demand <= 0n) continue;
    const backing: Array<{ rewardId: string; offsetUsdMicros: bigint }> = [];
    for (const w of sortedRewards) {
      if (demand <= 0n) break;
      if (!w.historicalRootPayoutIds.includes(root.rootPayoutId)) continue;
      const cap = remainingCapacity.get(w.rewardId) ?? 0n;
      if (cap <= 0n) continue;
      const offset = cap < demand ? cap : demand;
      backing.push({ rewardId: w.rewardId, offsetUsdMicros: offset });
      remainingCapacity.set(w.rewardId, cap - offset);
      demand -= offset;
    }

    const amount = backing.reduce((t, b) => t + b.offsetUsdMicros, 0n);
    if (amount > 0n) legs.push({ rootPayoutId: root.rootPayoutId, amountUsdMicros: amount, backing });
  }

  return legs;
}

/**
 * Build the complete plan from one snapshot. Deterministic. Whole-pool
 * selection mirrors the pre-existing request semantics (no partial amounts).
 * Backing offsets only CAP negative legs; they never consume reward amounts.
 */
export function planPayout(snapshot: PlannerSnapshot): PayoutPlan | PlannerFailure {
  const rewards = [...snapshot.rewards].sort((a, b) => a.rewardId.localeCompare(b.rewardId));
  const roots = [...snapshot.roots].sort(byRootOrder);
  const rawRewardMicros = rewards.reduce((t, r) => t + r.amountUsdMicros, 0n);

  const positiveLegs: PositiveLeg[] = roots
    .map((r) => ({ rootPayoutId: r.rootPayoutId, amountUsdMicros: reservablePositive(r) }))
    .filter((l) => l.amountUsdMicros > 0n);

  const negativeLegs = replanNegativeLegs(rewards, roots);

  const posTotal = positiveLegs.reduce((t, l) => t + l.amountUsdMicros, 0n);
  const negTotal = negativeLegs.reduce((t, l) => t + l.amountUsdMicros, 0n);
  const adjustedGrossUsdMicros = rawRewardMicros + posTotal - negTotal;

  if (adjustedGrossUsdMicros <= 0n) return { kind: "payout_nothing_payable" };
  if (snapshot.minimumUsdMicros !== null && adjustedGrossUsdMicros < snapshot.minimumUsdMicros) {
    return { kind: "payout_below_minimum", adjustedGrossUsdMicros, minimumUsdMicros: snapshot.minimumUsdMicros };
  }

  if (adjustedGrossUsdMicros > MAX_SAFE) return { kind: "payout_amount_out_of_range" };
  return { selectedRewards: rewards, positiveLegs, negativeLegs, rawRewardMicros, adjustedGrossUsdMicros };
}

export interface FrozenLeg {
  rootPayoutId: string;
  amountUsdMicros: bigint; /* signed */
}

export interface FrozenBacking {
  rootPayoutId: string;
  rewardId: string;
  offsetUsdMicros: bigint;
}

export interface FrozenSelection {
  rewardId: string;
  amountUsdMicros: bigint;
}

const legsEqual = (a: NegativeLeg, b: NegativeLeg): boolean =>
  a.rootPayoutId === b.rootPayoutId &&
  a.amountUsdMicros === b.amountUsdMicros &&
  a.backing.length === b.backing.length &&
  a.backing.every((x, i) => x.rewardId === b.backing[i].rewardId && x.offsetUsdMicros === b.backing[i].offsetUsdMicros);

/**
 * Commit admission (model section 5 + HIS review points 2/3/5). Revalidates a
 * frozen plan against fresh PRIORITY-AWARE root state WITHOUT resizing:
 * - structural invariants fail closed: signed nonzero integer legs, unique
 *   per root; positive-integer backing offsets, unique links, backing only to
 *   negative-leg roots, backing reward inside the frozen selection, per-root
 *   backing sum == negative leg magnitude; adjusted-gross identity exact.
 * - every frozen positive leg must still fit current reservable credit.
 * - the frozen negative legs must EXACTLY equal a fresh deterministic replan
 *   over the frozen selection (roots, amounts, backing offsets, in order).
 *   A newly REQUIRED withholding makes the plan stale even when the frozen
 *   plan carries no legs (the A-succeeds/B-processing/A-reverses/C-reserves/
 *   B-succeeds counterexample: paying C's selection without the now-required
 *   offset would pay duplicated reopened rewards against already-delivered
 *   dust). Deterministic planner inputs make the comparison well-defined.
 * Returns null when the plan still fits exactly; otherwise a typed staleness
 * reason. A stale plan is cancelled/requoted via pending -> failed, never
 * shrunk, resized, or settled.
 *
 * Caller contract: roots must be priority-adjusted for THIS payout - all
 * in-flight (processing/unknown) reservations plus earlier-created
 * pending_commit plans consume capacity first; this payout's own legs are
 * excluded. selectionHistory supplies each frozen reward's immutable
 * historical allocation roots from the DB (frozen backing alone cannot name
 * roots whose demand appeared only later). Ticket-refund revalidation stays
 * with the existing payout_pool_reduced guard; reward amounts and allocation
 * history are immutable, so only root credit/demand can go stale here.
 */
export function validateFrozenPlan(
  roots: RootState[],
  frozen: { selection: FrozenSelection[]; legs: FrozenLeg[]; backing: FrozenBacking[]; adjustedGrossUsdMicros: bigint },
  selectionHistory: (rewardId: string) => string[],
): { kind: "payout_stale_adjustment_plan"; detail: string } | null {
  const byRoot = new Map(roots.map((r) => [r.rootPayoutId, r] as const));
  const selected = new Map(frozen.selection.map((r) => [r.rewardId, r.amountUsdMicros] as const));

  let posTotal = 0n,
    negTotal = 0n;
  const legRoots = new Set<string>();
  const negByRoot = new Map<string, bigint>();
  for (const leg of frozen.legs) {
    if (typeof leg.amountUsdMicros !== "bigint" || leg.amountUsdMicros === 0n) {
      return { kind: "payout_stale_adjustment_plan", detail: `non-integer or zero leg on root ${leg.rootPayoutId}` };
    }

    if (legRoots.has(leg.rootPayoutId)) {
      return { kind: "payout_stale_adjustment_plan", detail: `duplicate leg for root ${leg.rootPayoutId}` };
    }

    legRoots.add(leg.rootPayoutId);
    if (leg.amountUsdMicros > 0n) posTotal += leg.amountUsdMicros;
    else negByRoot.set(leg.rootPayoutId, -leg.amountUsdMicros);
  }

  const backingByRoot = new Map<string, bigint>();
  const backingKeys = new Set<string>();
  for (const b of frozen.backing) {
    if (typeof b.offsetUsdMicros !== "bigint" || b.offsetUsdMicros <= 0n) {
      return {
        kind: "payout_stale_adjustment_plan",
        detail: `non-positive or non-integer backing offset on reward ${b.rewardId}`,
      };
    }

    const key = `${b.rootPayoutId}:${b.rewardId}`;
    if (backingKeys.has(key)) {
      return { kind: "payout_stale_adjustment_plan", detail: `duplicate backing link ${key}` };
    }

    backingKeys.add(key);
    if (!negByRoot.has(b.rootPayoutId)) {
      return {
        kind: "payout_stale_adjustment_plan",
        detail: `backing to root ${b.rootPayoutId} without a negative leg`,
      };
    }

    if (!selected.has(b.rewardId)) {
      return {
        kind: "payout_stale_adjustment_plan",
        detail: `backing reward ${b.rewardId} is not in this plan's frozen selection`,
      };
    }

    backingByRoot.set(b.rootPayoutId, (backingByRoot.get(b.rootPayoutId) ?? 0n) + b.offsetUsdMicros);
  }

  for (const [rootId, magnitude] of negByRoot) {
    if (backingByRoot.get(rootId) !== magnitude) {
      return {
        kind: "payout_stale_adjustment_plan",
        detail: `backing sum ${backingByRoot.get(rootId) ?? 0n} != negative leg ${magnitude} on root ${rootId}`,
      };
    }

    negTotal += magnitude;
  }

  const rawTotal = frozen.selection.reduce((t, r) => t + r.amountUsdMicros, 0n);
  if (rawTotal + posTotal - negTotal !== frozen.adjustedGrossUsdMicros) {
    return { kind: "payout_stale_adjustment_plan", detail: "adjusted gross identity no longer holds" };
  }

  for (const leg of frozen.legs) {
    const root = byRoot.get(leg.rootPayoutId);
    if (!root) return { kind: "payout_stale_adjustment_plan", detail: `root ${leg.rootPayoutId} has no settled state` };
    if (leg.amountUsdMicros > 0n && leg.amountUsdMicros > reservablePositive(root)) {
      return {
        kind: "payout_stale_adjustment_plan",
        detail: `positive leg ${leg.amountUsdMicros} exceeds reservable credit ${reservablePositive(root)} on root ${leg.rootPayoutId}`,
      };
    }
  }

  const selectionAsRewards: EligibleReward[] = frozen.selection.map((r) => ({
    rewardId: r.rewardId,
    amountUsdMicros: r.amountUsdMicros,
    historicalRootPayoutIds: selectionHistory(r.rewardId),
  }));
  const replanned = replanNegativeLegs(selectionAsRewards, roots);
  const frozenNegatives: NegativeLeg[] = [...negByRoot.entries()]
    .sort((a, b) => {
      const ra = byRoot.get(a[0])!,
        rb = byRoot.get(b[0])!;
      return ra.createdAt.localeCompare(rb.createdAt) || a[0].localeCompare(b[0]);
    })
    .map(([rootPayoutId, amountUsdMicros]) => ({
      rootPayoutId,
      amountUsdMicros,
      backing: frozen.backing
        .filter((b) => b.rootPayoutId === rootPayoutId)
        .sort((x, y) => x.rewardId.localeCompare(y.rewardId))
        .map((b) => ({ rewardId: b.rewardId, offsetUsdMicros: b.offsetUsdMicros })),
    }));
  if (replanned.length !== frozenNegatives.length || !replanned.every((l, i) => legsEqual(l, frozenNegatives[i]))) {
    return {
      kind: "payout_stale_adjustment_plan",
      detail: "required withholding changed since reservation (requote, not resize)",
    };
  }

  return null;
}
