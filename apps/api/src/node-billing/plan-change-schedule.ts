// Same-interval next-renewal DOWNGRADE via a Stripe subscription schedule.
// PURE: builds and validates payloads from FRESH provider facts passed in by the
// caller. No provider client, no DB, no route, no env. The caller (HIS orchestration)
// owns: creating the schedule (from_subscription), retrieving it, calling update with
// the payload below, idempotency, persistence and reconciliation.
//
// Rule for every unprovable case: HOLD (throw plan_change_schedule_hold_*), never drop a
// setting. Schedule update REPLACES the phases array, so any current-phase setting that
// is omitted from the payload is lost; therefore every non-null current-phase field is
// copied verbatim and any field we cannot prove we preserve causes a hold.
//
// Official refs (read 2026-11-14): docs.stripe.com/billing/subscriptions/subscription-schedules
// (+/use-cases: phase durations with end_behavior=release; from_subscription creates a
// one-phase schedule without prorations; modify schedule-attached subs via the Schedule
// API), docs.stripe.com/billing/subscriptions/upgrade-downgrade, /pending-updates,
// docs.stripe.com/api/subscription_schedules/update, /object.
import type Stripe from "stripe";
import { BillingError } from "./errors.js";
import type { ChangePlan } from "./plan-change-policy.js";

const hold = (reason: string): never => {
  throw new BillingError("plan_change_schedule_hold_" + reason, "Plan change could not be scheduled safely.", 409);
};

const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);

const isEmpty = (x: unknown) =>
  x === null || x === undefined || (Array.isArray(x) && x.length === 0) || (isObj(x) && Object.keys(x).length === 0);

const idOf = (x: unknown): string | null =>
  typeof x === "string" ? x : isObj(x) && typeof x.id === "string" ? x.id : null;

/** Raw Stripe JSON subset (snake_case, epoch seconds). Unknown keys are fine on the
 * subscription/schedule top level; UNKNOWN KEYS ON THE PHASE/ITEM HOLD (see below). */
export type RawSubscription = {
  id: string;
  object?: string;
  customer: unknown;
  status: string;
  livemode: boolean;
  schedule: unknown;
  pending_update: unknown;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  // Stripe 18.5: current_period_* live on the item; legacy top-level dates are accepted only if they agree.
  items: {
    data: Array<{
      id: string;
      quantity?: number;
      current_period_start?: number;
      current_period_end?: number;
      price?: { id?: string; recurring?: { interval?: string; interval_count?: number } };
    }>;
  };
  current_period_start?: number;
  current_period_end?: number;
};

export type RawSchedule = {
  id: string;
  object?: string;
  customer: unknown;
  subscription: unknown;
  status: string;
  livemode: boolean;
  end_behavior: string;
  released_at?: number | null;
  canceled_at?: number | null;
  current_phase: { start_date: number; end_date: number } | null;
  phases: any[];
};

// Phase fields we know how to preserve (copy when non-null) or must see empty.
const PHASE_COPY = [
  "automatic_tax",
  "billing_cycle_anchor",
  "collection_method",
  "currency",
  "default_payment_method",
  "default_tax_rates",
  "description",
  "invoice_settings",
  "metadata",
];

const PHASE_MUST_BE_EMPTY = [
  "add_invoice_items",
  "application_fee_percent",
  "billing_thresholds",
  "coupon",
  "discounts",
  "on_behalf_of",
  "transfer_data",
  "trial_end",
  "trial_start",
];

const PHASE_STRUCTURAL = ["start_date", "end_date", "items", "proration_behavior", "iterations", "duration"];
const ITEM_KNOWN = ["price", "plan", "quantity", "metadata", "tax_rates", "discounts", "billing_thresholds"];

export type ScheduleOptions = {
  /** Item metadata cannot be proven to belong to the OLD price vs the subscription item.
   * Default: hold when non-empty. HIS may opt in to copying it verbatim to both phases. */
  copyItemMetadata?: boolean;
};

type Ctx = { sub: RawSubscription; schedule: RawSchedule; change: ChangePlan };

function verifySubscriptionFacts(change: ChangePlan, sub: RawSubscription): void {
  const c = change.current;
  if (change.kind !== "downgrade") hold("not_downgrade");
  if (!isObj(sub) || sub.id !== c.subscriptionId || idOf(sub.customer) !== c.customerId) hold("subscription_mismatch");
  if (sub.livemode !== c.livemode || typeof sub.livemode !== "boolean") hold("mode_mismatch");
  if (sub.status !== "active") hold("subscription_not_active");
  if (!isEmpty(sub.pending_update)) hold("pending_update_present");
  if (sub.cancel_at_period_end !== false || (sub.cancel_at !== null && sub.cancel_at !== undefined))
    hold("cancellation_present");
  const items = sub.items?.data;
  if (!Array.isArray(items) || items.length !== 1) hold("not_single_item");
  const it = items[0];
  if (it.id !== c.itemId || it.quantity !== 1 || it.price?.id !== c.priceId) hold("item_mismatch");
  const rec = it.price?.recurring;
  if (!rec || rec.interval !== c.interval || rec.interval_count !== 1) hold("interval_not_single_period");
  const pick = (a: unknown, b: unknown): number | null => {
    const ia = a !== undefined && a !== null,
      ib = b !== undefined && b !== null;
    if (ia && ib && a !== b) return hold("period_dates_conflict");
    const v = ia ? a : ib ? b : null;
    return Number.isSafeInteger(v) ? (v as number) : null;
  };
  const start = pick(it.current_period_start, sub.current_period_start),
    end = pick(it.current_period_end, sub.current_period_end);
  if (end !== c.periodEnd || start !== c.periodStart) hold("period_changed");
}

function verifyItems(items: any, expectPrice: string, opts: ScheduleOptions): any {
  if (!Array.isArray(items) || items.length !== 1 || !isObj(items[0])) return hold("phase_not_single_item");
  const it = items[0];
  for (const k of Object.keys(it)) if (!ITEM_KNOWN.includes(k)) hold("unknown_item_field_" + k);
  const price = idOf(it.price) ?? idOf(it.plan);
  if (price !== expectPrice || it.quantity !== 1) hold("phase_item_mismatch");
  if (!isEmpty(it.tax_rates)) hold("item_tax_rates_present");
  if (!isEmpty(it.discounts) || !isEmpty(it.billing_thresholds)) hold("item_discount_or_threshold_present");
  if (!isEmpty(it.metadata) && !opts.copyItemMetadata) hold("item_metadata_present");
  return it;
}

function verifyPhaseSettings(phase: any): void {
  if (!isObj(phase)) hold("phase_invalid");
  for (const k of Object.keys(phase)) {
    if (!PHASE_COPY.includes(k) && !PHASE_MUST_BE_EMPTY.includes(k) && !PHASE_STRUCTURAL.includes(k))
      hold("unknown_phase_field_" + k);
  }

  for (const k of PHASE_MUST_BE_EMPTY) if (!isEmpty(phase[k])) hold("phase_field_unpreservable_" + k);
}

/** Base checks on the freshly created/retrieved schedule BEFORE the update. */
export function verifyScheduleBase(
  change: ChangePlan,
  sub: RawSubscription,
  schedule: RawSchedule,
  opts: ScheduleOptions = {},
): { phase0: any } {
  verifySubscriptionFacts(change, sub);
  const c = change.current;
  if (!isObj(schedule) || (schedule.object !== undefined && schedule.object !== "subscription_schedule"))
    hold("schedule_invalid");
  if (idOf(schedule.subscription) !== c.subscriptionId || idOf(sub.schedule) !== schedule.id)
    hold("schedule_subscription_mismatch");
  if (idOf(schedule.customer) !== c.customerId || schedule.livemode !== c.livemode)
    hold("schedule_owner_or_mode_mismatch");
  if (schedule.status !== "active") hold("schedule_not_active");
  if (schedule.end_behavior !== "release") hold("end_behavior_not_release");
  if (!Array.isArray(schedule.phases) || schedule.phases.length !== 1) hold("schedule_not_single_phase");
  const p0 = schedule.phases[0];
  verifyPhaseSettings(p0);
  const cp = schedule.current_phase;
  if (
    !cp ||
    cp.end_date !== c.periodEnd ||
    p0.end_date !== c.periodEnd ||
    !Number.isSafeInteger(p0.start_date) ||
    p0.start_date !== cp.start_date
  )
    hold("phase_period_mismatch");
  if (p0.start_date > c.periodStart) hold("phase_starts_after_period");
  verifyItems(p0.items, c.priceId, opts);
  return { phase0: p0 };
}

type PhaseWrite = Stripe.SubscriptionScheduleUpdateParams.Phase;

/** The setting subset we preserve, typed as the installed Stripe SDK's phase WRITE params. */
export type PhaseSettings = Pick<
  PhaseWrite,
  | "automatic_tax"
  | "billing_cycle_anchor"
  | "collection_method"
  | "currency"
  | "default_payment_method"
  | "default_tax_rates"
  | "description"
  | "invoice_settings"
  | "metadata"
>;

const bad = (k: string): never => hold("setting_unnormalizable_" + k);
const str = (x: unknown, k: string): string => (typeof x === "string" && x.length > 0 ? x : bad(k));
const idStr = (x: unknown, k: string): string => idOf(x) ?? bad(k);

const onlyKeys = (o: Record<string, any>, allowed: string[], k: string) => {
  for (const key of Object.keys(o)) if (!allowed.includes(key)) bad(k + "_" + key);
};

type Liab = { type: "account" | "self"; account?: string };

const liab = (l: any, k: string): Liab | undefined => {
  if (l === null || l === undefined) return undefined;
  if (!isObj(l)) return bad(k);
  onlyKeys(l, ["type", "account"], k);
  if (l.type !== "account" && l.type !== "self") return bad(k);
  const type: "account" | "self" = l.type;
  if (l.account !== null && l.account !== undefined) return { type, account: idStr(l.account, k) };
  if (type === "account") return bad(k);
  return { type };
};

/** Converts a RETRIEVED phase's settings into valid schedule WRITE params (expanded objects
 * become ids, retrieval-only fields are dropped only where they carry no setting, null/empty
 * means "unset" and is omitted). Anything with an unrecognised shape or key HOLDS rather than
 * being round-tripped. Also used to compare a retrieved phase with the intended payload. */
export function normalizePhaseSettings(phase: any): PhaseSettings {
  const out: PhaseSettings = {};
  const nn = (k: string) => phase[k] !== null && phase[k] !== undefined;
  if (nn("automatic_tax")) {
    const t = phase.automatic_tax;
    if (!isObj(t)) bad("automatic_tax");
    onlyKeys(t, ["enabled", "liability", "disabled_reason"], "automatic_tax");
    if (typeof t.enabled !== "boolean") bad("automatic_tax");
    const l = liab(t.liability, "automatic_tax_liability");
    out.automatic_tax = { enabled: t.enabled as boolean, ...(l ? { liability: l } : {}) };
  }

  if (nn("billing_cycle_anchor")) {
    const v = phase.billing_cycle_anchor;
    if (v === "automatic" || v === "phase_start") out.billing_cycle_anchor = v;
    else bad("billing_cycle_anchor");
  }

  if (nn("collection_method")) {
    const v = phase.collection_method;
    if (v === "charge_automatically" || v === "send_invoice") out.collection_method = v;
    else bad("collection_method");
  }

  if (nn("currency")) out.currency = str(phase.currency, "currency");
  if (nn("default_payment_method"))
    out.default_payment_method = idStr(phase.default_payment_method, "default_payment_method");
  if (nn("default_tax_rates")) {
    if (!Array.isArray(phase.default_tax_rates)) bad("default_tax_rates");
    if (phase.default_tax_rates.length)
      out.default_tax_rates = phase.default_tax_rates.map((x: unknown) => idStr(x, "default_tax_rates"));
  }

  if (nn("description")) out.description = str(phase.description, "description");
  if (nn("invoice_settings")) {
    const i = phase.invoice_settings;
    if (!isObj(i)) bad("invoice_settings");
    onlyKeys(i, ["account_tax_ids", "days_until_due", "issuer"], "invoice_settings");
    const o: NonNullable<PhaseWrite["invoice_settings"]> = {};
    if (i.account_tax_ids !== null && i.account_tax_ids !== undefined) {
      if (!Array.isArray(i.account_tax_ids)) bad("invoice_settings");
      if (i.account_tax_ids.length)
        o.account_tax_ids = i.account_tax_ids.map((x: unknown) => idStr(x, "invoice_settings"));
    }

    if (i.days_until_due !== null && i.days_until_due !== undefined) {
      if (!Number.isSafeInteger(i.days_until_due) || i.days_until_due < 0) bad("invoice_settings");
      o.days_until_due = i.days_until_due as number;
    }

    const l = liab(i.issuer, "invoice_settings_issuer");
    if (l) o.issuer = l;
    if (Object.keys(o).length) out.invoice_settings = o;
  }

  if (nn("metadata")) {
    const m = phase.metadata;
    if (!isObj(m)) bad("metadata");
    const md: Record<string, string> = {};
    for (const [k, v] of Object.entries(m)) {
      if (typeof v !== "string") bad("metadata");
      md[k] = v as string;
    }

    if (Object.keys(md).length) out.metadata = md;
  }

  return out;
}

const stable = (v: any): string =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? "[" + v.map(stable).join(",") + "]"
      : "{" +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ":" + stable(v[k]))
          .join(",") +
        "}";

/** Exact calendar end of one billing interval after `start` (UTC, day clamped to month end). */
export function addIntervalEnd(start: number, interval: string): number {
  const d = new Date(start * 1000);
  if (interval === "month" || interval === "year") {
    const months = interval === "year" ? 12 : 1;
    const y = d.getUTCFullYear(),
      m = d.getUTCMonth() + months,
      day = d.getUTCDate();
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Math.floor(
      Date.UTC(y, m, Math.min(day, last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) / 1000,
    );
  }

  return hold("interval_unsupported");
}

/** Assignable to Stripe.SubscriptionScheduleUpdateParams (compile-checked in the test suite). */
export type SchedulePayload = {
  proration_behavior: "none";
  end_behavior: "release";
  phases: [PhaseWrite, PhaseWrite];
};

/** Pure builder: returns the exact body for a schedule UPDATE. Phase 0 = the CURRENT phase
 * unchanged (same start_date, price, settings, end at period end). Phase 1 = target price,
 * starting exactly at period end, one billing period (duration), then release. No proration. */
export function buildDowngradeSchedulePayload(
  change: ChangePlan,
  sub: RawSubscription,
  schedule: RawSchedule,
  opts: ScheduleOptions = {},
): SchedulePayload {
  const { phase0 } = verifyScheduleBase(change, sub, schedule, opts);
  const c = change.current;
  const item0 = phase0.items[0];
  const keepMeta = !isEmpty(item0.metadata);
  const meta: Record<string, string> = {};
  if (keepMeta) {
    if (!isObj(item0.metadata)) hold("item_metadata_present");
    for (const [k, v] of Object.entries(item0.metadata)) {
      if (typeof v !== "string") hold("item_metadata_present");
      meta[k] = v as string;
    }
  }

  const mk = (price: string): Stripe.SubscriptionScheduleUpdateParams.Phase.Item => ({
    price,
    quantity: 1,
    ...(keepMeta ? { metadata: { ...meta } } : {}),
  });
  const settings = () => normalizePhaseSettings(phase0); // fresh objects per phase, no shared references
  return {
    proration_behavior: "none",
    end_behavior: "release",
    phases: [
      {
        ...settings(),
        start_date: phase0.start_date as number,
        end_date: c.periodEnd,
        items: [mk(c.priceId)],
        proration_behavior: "none",
      },
      {
        ...settings(),
        start_date: c.periodEnd,
        duration: { interval: change.target.interval, interval_count: 1 },
        items: [mk(change.target.priceId)],
        proration_behavior: "none",
      },
    ],
  };
}

/** Idempotency identity derivation (the caller persists the request id BEFORE any call).
 * Stripe v1 keys may be pruned after >= 24h: callers must live-revalidate before any
 * replay older than that (see replay guard in verifyScheduleBase: a schedule that
 * already holds the two-phase plan fails 'schedule_not_single_phase', i.e. holds). */
export const scheduleCreateKey = (requestId: string) => `plan-change:${requestId}:schedule-create`;
export const scheduleUpdateKey = (requestId: string) => `plan-change:${requestId}:schedule-update`;

/** Classifies a freshly retrieved schedule for reconciliation after an unknown outcome. */
export function classifyScheduleState(
  change: ChangePlan,
  sub: RawSubscription,
  schedule: RawSchedule | null,
  intended: SchedulePayload | null = null,
  opts: ScheduleOptions = {},
): "no_schedule" | "base_schedule" | "downgrade_scheduled" | "released_or_canceled" | "conflict" {
  try {
    if (!schedule) {
      return sub && idOf(sub.schedule) === null ? "no_schedule" : "conflict";
    }

    // Ownership/mode binding BEFORE any terminal-status interpretation (standalone misuse guard).
    const c = change.current;
    if (
      !isObj(schedule) ||
      idOf(schedule.subscription) !== c.subscriptionId ||
      idOf(schedule.customer) !== c.customerId ||
      schedule.livemode !== c.livemode ||
      typeof schedule.livemode !== "boolean"
    )
      return "conflict";
    if (schedule.status === "released" || schedule.status === "canceled") return "released_or_canceled";
    if (schedule.phases?.length === 1) {
      verifyScheduleBase(change, sub, schedule, opts);
      return "base_schedule";
    }

    if (!intended) return "conflict";
    verifyScheduledDowngrade(change, sub, schedule, intended, opts);
    return "downgrade_scheduled";
  } catch {
    return "conflict";
  }
}

/** The intended payload must itself match the change (the caller persists it before the update). */
function verifyIntended(change: ChangePlan, intended: SchedulePayload, opts: ScheduleOptions): void {
  const c = change.current;
  if (
    !isObj(intended) ||
    intended.proration_behavior !== "none" ||
    intended.end_behavior !== "release" ||
    !Array.isArray(intended.phases) ||
    intended.phases.length !== 2
  )
    hold("intended_payload_invalid");
  const [a, b] = intended.phases as any[];
  if (!isObj(a) || !isObj(b)) return hold("intended_payload_invalid");
  if (
    a.end_date !== c.periodEnd ||
    b.start_date !== c.periodEnd ||
    a.proration_behavior !== "none" ||
    b.proration_behavior !== "none"
  )
    hold("intended_payload_invalid");
  if (!isObj(b.duration) || b.duration.interval !== change.target.interval || b.duration.interval_count !== 1)
    hold("intended_payload_invalid");
  verifyItems(a.items, c.priceId, opts);
  verifyItems(b.items, change.target.priceId, opts);
  for (const k of PHASE_COPY) if (stable(a[k] ?? null) !== stable(b[k] ?? null)) hold("intended_payload_invalid");
}

/** Proof that the update landed exactly as planned: fresh retrieve of schedule + subscription
 * compared with the FROZEN intended payload the caller saved before the update (not merely
 * phase vs phase). Still not a plan change: the plan only changes when the phase starts
 * (verified separately by the renewal path); current price/entitlement are untouched until then. */
export function verifyScheduledDowngrade(
  change: ChangePlan,
  sub: RawSubscription,
  schedule: RawSchedule,
  intended: SchedulePayload,
  opts: ScheduleOptions = {},
): { scheduled: true; scheduleId: string; effectiveAt: number } {
  verifySubscriptionFacts(change, sub);
  const c = change.current;
  verifyIntended(change, intended, opts);
  if (!isObj(schedule) || idOf(schedule.subscription) !== c.subscriptionId || idOf(sub.schedule) !== schedule.id)
    hold("schedule_subscription_mismatch");
  if (idOf(schedule.customer) !== c.customerId || schedule.livemode !== c.livemode)
    hold("schedule_owner_or_mode_mismatch");
  if (schedule.status !== "active" || schedule.end_behavior !== "release") hold("schedule_state_mismatch");
  if (!Array.isArray(schedule.phases) || schedule.phases.length !== 2) hold("schedule_not_two_phase");
  for (let i = 0; i < 2; i++) {
    const r = schedule.phases[i],
      w = (intended.phases as any[])[i];
    verifyPhaseSettings(r);
    if (r.start_date !== w.start_date) hold("phase_boundary_mismatch");
    if (r.proration_behavior !== "none") hold("proration_not_none");
    const ri = verifyItems(r.items, i === 0 ? c.priceId : change.target.priceId, opts);
    if (stable(ri.metadata ?? {}) !== stable(w.items[0].metadata ?? {})) hold("phase_item_mismatch");
    // every retrieved setting, normalized to write form, must equal the frozen intended one
    const got = normalizePhaseSettings(r),
      want: Record<string, unknown> = {};
    for (const k of PHASE_COPY) if (w[k] !== undefined && w[k] !== null) want[k] = w[k];
    if (stable(got) !== stable(want)) hold("phase_settings_differ_from_intended");
  }

  const [a, b] = schedule.phases;
  if (a.end_date !== c.periodEnd) hold("phase_boundary_mismatch");
  const expectEnd = addIntervalEnd(c.periodEnd, change.target.interval);
  const d = b.duration,
    hasEnd = b.end_date !== undefined && b.end_date !== null,
    hasDur = d !== undefined && d !== null;
  if (!hasEnd && !hasDur) hold("phase1_length_invalid");
  if (hasEnd && b.end_date !== expectEnd) hold("phase1_length_invalid");
  if (hasDur && !(isObj(d) && d.interval === change.target.interval && d.interval_count === 1))
    hold("phase1_length_invalid");
  return { scheduled: true, scheduleId: schedule.id, effectiveAt: c.periodEnd };
}
