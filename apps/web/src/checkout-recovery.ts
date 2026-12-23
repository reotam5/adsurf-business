import { useEffect } from "react";
import i18n from "i18next";
import { billing, StudioError } from "./api";
import { toast } from "./toasts";
import { invalidateBalanceReads, notifyCreditsRefresh } from "./credits-refresh";

// CRD: automatic recovery of the signed-in user's own unconfirmed pack checkouts (modal/tab
// closed while pending, reload, webhook not delivered). Nothing is stored client-side and no id
// is sent: the server verifies the caller's durable pending pack intents against Stripe and
// fulfills each exactly once.
//
// Ownership: every authenticated surface holds a LEASE reporting its session state
// (pending | signed-in user | signed-out). The owner is derived from the leases; unresolved
// ("pending") sessions never change it, two leases disagreeing on the user means "unknown" (no
// recovery, no side effects), and unmounting removes the lease. A result is applied only when the
// owner and ownerEpoch are unchanged since the request began and at least one lease is mounted.
// ownerEpoch bumps only when a known user changes to a DIFFERENT user or signed-out.
type Lease = { kind: "pending" | "user" | "out"; userId: string | null };

const leases = new Map<symbol, Lease>();
let owner: string | null | undefined; // undefined = not (yet) known
let ownerEpoch = 0;

function recompute(): void {
  const users = new Set<string>();
  let out = false;
  for (const l of leases.values()) {
    if (l.kind === "user" && l.userId) users.add(l.userId);
    else if (l.kind === "out") out = true;
  }

  let next: string | null | undefined;
  // A resolved signed-out surface is authoritative (every surface reads the same session): a
  // stale user lease elsewhere must never keep recovery alive for a logged-out browser.
  if (out) next = null;
  else if (users.size > 1)
    next = undefined; // surfaces disagree: unknown, do nothing
  else if (users.size === 1) next = [...users][0];
  else next = owner; // all pending / no leases: keep what we knew
  if (typeof owner === "string" && next !== owner) {
    ownerEpoch++;
    invalidateBalanceReads();
  }

  owner = next;
  // No active owner (or a different one) => nothing may fire later for the old user.
  for (const [u, st] of states) {
    if (owner !== u || leases.size === 0) {
      if (st.timer) {
        clearTimeout(st.timer);
        st.timer = null;
      }

      st.budget = 0;
    }
  }
}

// True while at least one authenticated surface is mounted (a result with nobody to show it to is dropped).
export function checkoutSurfaceMounted(): boolean {
  return leases.size > 0;
}

export function checkoutEpoch(): number {
  return ownerEpoch;
}

export function checkoutOwnerChangedSince(epoch: number): boolean {
  return ownerEpoch !== epoch;
}

const states = new Map<string, St>();

type St = { inFlight: boolean; last: number; timer: ReturnType<typeof setTimeout> | null; budget: number };

const MIN_GAP_MS = 60_000; // between fresh (mount-triggered) passes per user
const FOLLOW_BUDGET = 4; // follow-up/retry passes after one fresh trigger (no endless polling)
const MORE_GAP_MS = 2_000; // more candidates than one pass covers
const RETRY_GAP_MS = 15_000; // provider still processing, or transient failure

const stFor = (u: string): St => {
  let s = states.get(u);
  if (!s) {
    s = { inFlight: false, last: 0, timer: null, budget: 0 };
    states.set(u, s);
  }

  return s;
};

const active = (u: string) => owner === u && leases.size > 0;

function schedule(u: string, ms: number): void {
  const st = stFor(u);
  if (st.timer) return;
  st.timer = setTimeout(() => {
    st.timer = null;
    void run(u);
  }, ms);
}

// Fresh trigger (a surface mounted / resolved to this user): never dropped, only deferred.
function request(u: string): void {
  const st = stFor(u);
  st.budget = FOLLOW_BUDGET;
  if (st.inFlight || st.timer) return;
  const wait = Math.max(0, st.last + MIN_GAP_MS - Date.now());
  if (wait > 0) schedule(u, wait);
  else void run(u);
}

async function run(u: string): Promise<void> {
  const st = stFor(u);
  if (st.inFlight || !active(u)) return;
  st.inFlight = true;
  st.last = Date.now();
  const epoch = ownerEpoch;
  try {
    const r = (await billing.recoverPending()).recover;
    if (!active(u) || ownerEpoch !== epoch) {
      st.last = 0;
      return;
    } // belongs to a previous account/session: drop silently

    if (r.newlyGranted > 0) {
      // Every mounted balance surface re-reads through its onCreditsRefresh subscriber; reads
      // started before this notify are discarded as stale (credits-refresh read guard).
      notifyCreditsRefresh();
      toast(i18n.t("クレジットを反映しました。"), false);
    }

    if ((r.remaining > 0 || r.processing > 0) && st.budget > 0) {
      st.budget--;
      schedule(u, r.remaining > 0 ? MORE_GAP_MS : RETRY_GAP_MS);
    }
  } catch (e) {
    st.last = 0;
    const noRetry = e instanceof StudioError && (e.status === 401 || e.status === 503);
    if (!noRetry && active(u) && ownerEpoch === epoch && st.budget > 0) {
      st.budget--;
      schedule(u, RETRY_GAP_MS);
    } // transient: bounded retry
  } finally {
    st.inFlight = false;
  }
}

// Mount on every authenticated surface (app shell, standalone editor). Pass the surface's own
// session state: pending=true until the session resolved, userId null when resolved signed-out.
export function useCheckoutRecovery(pending: boolean, userId: string | null | undefined): void {
  useEffect(() => {
    const id = Symbol("lease");
    leases.set(
      id,
      pending ? { kind: "pending", userId: null } : userId ? { kind: "user", userId } : { kind: "out", userId: null },
    );
    recompute();
    if (!pending && userId && active(userId)) request(userId);
    return () => {
      leases.delete(id);
      recompute();
    };
  }, [pending, userId]);
}
