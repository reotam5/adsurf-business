import i18n from "i18next";
import { billing, StudioError } from "./api";
import { trackAdsPurchaseConversion } from "./analytics";
import { toast } from "./toasts";
import { notifyCreditsRefresh } from "./credits-refresh";
import { checkoutEpoch, checkoutOwnerChangedSince, checkoutSurfaceMounted } from "./checkout-recovery";

// CRD: shared checkout completion controller. The embedded modal and both ?checkout=success
// return surfaces (billing page, editor) use it, so "credits reflected" is claimed only after
// the server verified the owned pack purchase against Stripe and the ledger.
//   fulfilled   server verified + credited (exactly once)
//   pending     Stripe says payment not complete yet (nothing was granted)
//   expired     Stripe says the session expired unpaid (authoritative: no payment taken)
//   refused     server definitively refused (not found / mismatch / bad id); NOT proof of payment
//   signed_out  401
//   transient   network / 5xx; says nothing about the purchase
//   unsupported plan session: fulfillment is webhook-owned, nothing claimed here
//   cancelled   caller abandoned this attempt (closed / unmounted / superseded)
export type CheckoutOutcome =
  "fulfilled" | "pending" | "expired" | "refused" | "signed_out" | "transient" | "unsupported" | "cancelled";

const ATTEMPTS = 8;
const GAP_MS = 1500;

async function once(sessionId: string): Promise<CheckoutOutcome> {
  try {
    const r = (await billing.reconcile(sessionId)).reconcile;
    if (r.status === "fulfilled") return "fulfilled";
    if (r.status === "expired") return "expired";
    if (r.status === "unsupported") return "unsupported";
    return "pending";
  } catch (e) {
    if (e instanceof StudioError) {
      if (e.status === 401) return "signed_out";
      if (e.status >= 400 && e.status < 500) return "refused";
    }

    return "transient";
  }
}

// Polls only while the outcome can still change (pending / transient). Definitive outcomes
// return immediately. isCancelled is checked after every await.
export async function confirmPackCheckout(sessionId: string, isCancelled: () => boolean): Promise<CheckoutOutcome> {
  let last: CheckoutOutcome = "pending";
  for (let i = 0; i < ATTEMPTS; i++) {
    last = await once(sessionId);
    if (isCancelled()) return "cancelled";
    if (last !== "pending" && last !== "transient") {
      // TRK #58: server verified fulfillment - the browser-side Google Ads conversion
      // (deduped by session id inside) may fire now. The webhook's server-side purchase
      // shares the same transaction id.
      if (last === "fulfilled") trackAdsPurchaseConversion(sessionId);
      return last;
    }

    await new Promise((res) => setTimeout(res, GAP_MS));
    if (isCancelled()) return "cancelled";
  }

  return last;
}

// CRD: plan completion controller for the MOUNTED embedded plan checkout. Same polling
// discipline as packs, but bound to the mounted session: the server reconciles exactly this
// session, and fulfilled/expired require the server's echoed sessionId (and the purchased
// itemKey for fulfilled) to equal this checkout's. expired is terminal (session expired
// unpaid: no payment taken).
//
// Two distinct refusals: an IDENTITY refusal (the server's echoed sessionId, or a fulfilled
// itemKey, does not match THIS checkout - the response cannot belong to it) never continues
// to access recovery; a GENERIC refusal (unknown/other-user session, verification failure)
// may recover existing access only. Same refusal copy for both - the distinction is internal.
export type PlanConfirmResult = { outcome: CheckoutOutcome; identityRefusal: boolean };

export async function confirmPlanCheckoutDetailed(
  sessionId: string,
  itemKey: string,
  isCancelled: () => boolean,
): Promise<PlanConfirmResult> {
  let last: CheckoutOutcome = "pending";
  let identityRefusal = false;
  for (let i = 0; i < ATTEMPTS; i++) {
    try {
      const r = (await billing.reconcilePlanSession(sessionId)).reconcile;
      if (r.sessionId !== sessionId) {
        last = "refused";
        identityRefusal = true;
      } else if (r.status === "fulfilled") {
        if (r.itemKey === itemKey) {
          last = "fulfilled";
          trackAdsPurchaseConversion(sessionId);
        } else {
          last = "refused";
          identityRefusal = true;
        }
      } else last = r.status === "expired" ? "expired" : "pending";
    } catch (e) {
      if (e instanceof StudioError) {
        if (e.status === 401) last = "signed_out";
        else if (e.status >= 400 && e.status < 500) last = "refused";
        else last = "transient";
      } else last = "transient";
    }

    if (isCancelled()) return { outcome: "cancelled", identityRefusal: false };
    if (last !== "pending" && last !== "transient") return { outcome: last, identityRefusal };
    await new Promise((res) => setTimeout(res, GAP_MS));
    if (isCancelled()) return { outcome: "cancelled", identityRefusal: false };
  }

  return { outcome: last, identityRefusal };
}

export async function confirmPlanCheckout(
  sessionId: string,
  itemKey: string,
  isCancelled: () => boolean,
): Promise<CheckoutOutcome> {
  return (await confirmPlanCheckoutDetailed(sessionId, itemKey, isCancelled)).outcome;
}

// Inline access-recovery handoff set: the exhausted outcomes under which a signed-in inline
// caller with a continuation may still recover ACCESS (the plan can be active via webhook).
// fulfilled continues on its own path; cancelled/signed_out never hand off. Access recovery
// never claims THIS session paid - it only re-checks any-plan access.
export function planHandoffOutcome(o: CheckoutOutcome): boolean {
  return o === "pending" || o === "transient" || o === "refused" || o === "expired";
}

// Plan-specific completion copy: a plan purchase is not a credit grant, so fulfilled uses the
// plan message instead of the pack "credits reflected" toast. Other outcomes are shared.
export function planOutcomeMessage(o: CheckoutOutcome): string {
  return o === "fulfilled" ? i18n.t("プランを反映しました。") : outcomeMessage(o);
}

export function outcomeMessage(o: CheckoutOutcome): string {
  const t = (k: string) => i18n.t(k);
  switch (o) {
    case "fulfilled":
      return t("クレジットを反映しました。");
    case "pending":
      return t("お支払いの完了がまだ確認できていません。しばらくしてからもう一度確認してください。");
    case "expired":
      return t("この決済セッションは完了前に期限切れになりました。お支払いは発生していません。");
    case "refused":
      return t("購入内容を確認できませんでした。残高に反映されない場合はサポートにお問い合わせください。");
    case "signed_out":
      return t("ログインの有効期限が切れました。ログインし直してから、もう一度確認してください。");
    case "transient":
      return t("通信に失敗したため確認できませんでした。もう一度確認してください。");
    default:
      return "";
  }
}

// Return from a redirect (?checkout=success&session_id=...). Module-level dedupe so a
// remount/StrictMode double-run never starts two loops; the server is idempotent anyway.
const returning = new Set<string>();

export function afterCheckoutReturn(sessionId: string | null): void {
  notifyCreditsRefresh();
  if (!sessionId || returning.has(sessionId)) return;
  returning.add(sessionId);
  const epoch = checkoutEpoch();
  const changed = () => checkoutOwnerChangedSince(epoch) || !checkoutSurfaceMounted(); // account switched / signed out / every authenticated surface unmounted
  void confirmPackCheckout(sessionId, changed).then((o) => {
    returning.delete(sessionId);
    if (o === "unsupported" || o === "cancelled" || changed()) return;
    notifyCreditsRefresh();
    const msg = outcomeMessage(o);
    if (msg) toast(msg, o !== "fulfilled");
  });
}
