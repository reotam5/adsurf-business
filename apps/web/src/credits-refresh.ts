import { billing, type BillingBalance } from "./api";

// CBR: shared credit-balance invalidation. A completed purchase (embedded checkout
// onComplete, or a ?checkout=success return on any page) notifies; subscribers (shell
// sidebar, billing page, editor purchase modal) refetch. The credit grant settles via
// webhook and can lag the checkout redirect, so subscribers poll briefly through the
// settle window instead of reading once. Mirrors toasts.tsx's tiny pub/sub pattern.

type Listener = () => void;

const listeners = new Set<Listener>();
let lastNotifyAt = 0;

export function onCreditsRefresh(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// CRD: balance-read freshness. Any read that STARTED before the latest purchase/recovery notify
// or account change is stale (it may predate the grant) and must not overwrite a newer value,
// whichever surface issued it (shell/billing/modal initial reads and settle polls alike).
// Reads started after the notify (the subscribers' own refetches) are current.
let readSeq = 0;
let staleFloor = 0;

export function invalidateBalanceReads(): void {
  staleFloor = readSeq;
}

export function loadBalanceOnce(apply: (b: BillingBalance | null) => void): () => void {
  const seq = ++readSeq;
  let cancelled = false;
  billing
    .balance()
    .then((b) => {
      if (!cancelled && seq > staleFloor) apply(b);
    })
    .catch(() => {
      if (!cancelled && seq > staleFloor) apply(null);
    });
  return () => {
    cancelled = true;
  };
}

export function notifyCreditsRefresh(): void {
  invalidateBalanceReads();
  lastNotifyAt = Date.now();
  listeners.forEach((l) => l());
}

// Mount-order race cover: a fresh page load lands on ?checkout=success and the owning
// page's effect notifies before ancestor subscribers (shell sidebar) have registered.
// A subscriber that mounts within the settle window of the last notify refreshes as if
// it had heard it.
export function creditsRefreshSignaledRecently(): boolean {
  return lastNotifyAt !== 0 && Date.now() - lastNotifyAt < 30_000;
}

// Immediate refetch, then 2s polls until the balance moves from the first read (webhook
// settle landing late) or the ~20s window closes. Equal early reads prove nothing - the
// grant may simply not have landed yet - so only an observed change ends the poll early.
// Returns a cancel.
export function refetchBalanceThroughSettle(apply: (b: BillingBalance | null) => void): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let first: number | null = null;
  let reads = 0;
  const tick = async () => {
    let value: number | null = null;
    try {
      const seq = ++readSeq;
      const b = await billing.balance();
      if (cancelled) return;
      // A read that started before a grant/account change is stale: a newer refetch owns the value.
      if (seq > staleFloor) {
        apply(b);
        value = b?.balance?.balance ?? null;
      }
    } catch {
      if (cancelled) return;
      // a transient read failure says nothing about the balance; keep the window alive
    }

    reads += 1;
    if (first === null && value !== null) first = value;
    const settled = first !== null && value !== null && value !== first;
    if (settled || reads >= 10) return;
    timer = setTimeout(() => void tick(), 2000);
  };
  void tick();
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}
