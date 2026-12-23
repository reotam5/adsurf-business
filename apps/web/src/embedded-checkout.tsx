import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectSessionGeneration,
  isConnectSessionCurrent,
  subscribeConnectSessionInvalidation,
} from "./connect-session-lifecycle";
import { useTranslation } from "react-i18next";
import { notifyCreditsRefresh } from "./credits-refresh";
import { restoreFocusTo } from "./modal-focus";
import {
  confirmPackCheckout,
  confirmPlanCheckoutDetailed,
  planHandoffOutcome,
  planOutcomeMessage,
  outcomeMessage,
  type CheckoutOutcome,
} from "./checkout-completion";
import { toast } from "./toasts";
// EMB: Shared Stripe embedded checkout. Onboarding supplies inline + onCompleted;
// that callback waits for active subscription entitlement before allowing continuation.
// Other callers retain existing pack/card-setup behavior.
// Stripe embedded checkout (inline styles only - keeps this component independent of
// shared stylesheets owned by other work lanes). Completing payment usually redirects to
// ?checkout=success via the session return_url; with redirect_on_completion "if_required"
// a payment can instead complete inline, which fires onComplete - that path notifies the
// shared credit-balance refresh (CBR) and closes, since a completed session is not
// "abandoned". Closing without completing abandons the session (the next purchase reuses
// the same open session server-side).
const checkoutSecretGenerations = new Map<string, number>();
let checkoutSecretBindingQueue: Promise<void> = Promise.resolve();

export function EmbeddedCheckoutModal({
  clientSecret,
  publishableKey,
  packSessionId,
  planSession = null,
  onClose,
  inline = false,
  onCompleted,
  onMountLoading,
  returnFocusTo,
}: {
  inline?: boolean;
  onMountLoading?: (loading: boolean) => void;
  onCompleted?: () => void;
  clientSecret: string;
  publishableKey: string;
  packSessionId?: string | null;
  planSession?: { sessionId: string; itemKey: string } | null;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const documentGeneration = useRef(connectSessionGeneration());
  const [closedSession, setClosedSession] = useState(false);
  const mountLoadingRef = useRef(onMountLoading);
  mountLoadingRef.current = onMountLoading;
  const [frameReady, setFrameReady] = useState(false);
  const completedRef = useRef(onCompleted);
  completedRef.current = onCompleted;
  const [mountError, setMountError] = useState(false),
    [mountAttempt, setMountAttempt] = useState(0);
  // CRD: for a PACK purchase (packSessionId set) completion is confirmed server-side before
  // success is claimed; for a PLAN purchase (planSession set) completion is confirmed through
  // the session-bound endpoint (fulfilled requires the echoed session id + item to match).
  // Free card setup passes neither and keeps the old behavior.
  // attemptRef is a generation token: close/unmount/session change/new attempt invalidate
  // any in-flight confirmation so a stale one can never toast, refresh or close.
  const [settle, setSettle] = useState<
    "idle" | "checking" | Exclude<CheckoutOutcome, "fulfilled" | "cancelled" | "unsupported">
  >("idle");
  // genRef is the session generation: the effect bumps it on setup AND unconditionally on
  // cleanup (close / unmount / packSessionId change), so any confirmation started under an
  // older generation sees genRef !== its captured value and drops its result.
  const genRef = useRef(0);
  const checkingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    genRef.current++;
    checkingRef.current = false;
    setSettle("idle");
    return () => {
      genRef.current++;
      checkingRef.current = false;
    };
  }, [packSessionId, planSession?.sessionId]);
  const confirm = useCallback(async () => {
    if (!isConnectSessionCurrent(documentGeneration.current)) {
      setClosedSession(true);
      return;
    }

    if (!packSessionId && !planSession) {
      if (completedRef.current) {
        completedRef.current();
        return;
      }

      notifyCreditsRefresh();
      onCloseRef.current();
      return;
    }

    if (checkingRef.current) return; // in-flight guard (retry button is also hidden while checking)
    checkingRef.current = true;
    const my = genRef.current;
    setSettle("checking");
    // PACK confirms through the pack endpoint (unchanged); PLAN confirms through the
    // session-bound endpoint against THIS mounted session and purchased item.
    let o: CheckoutOutcome,
      identityRefusal = false;
    if (packSessionId)
      o = await confirmPackCheckout(
        packSessionId,
        () => genRef.current !== my || !isConnectSessionCurrent(documentGeneration.current),
      );
    else {
      const pr = await confirmPlanCheckoutDetailed(
        planSession!.sessionId,
        planSession!.itemKey,
        () => genRef.current !== my || !isConnectSessionCurrent(documentGeneration.current),
      );
      o = pr.outcome;
      identityRefusal = pr.identityRefusal;
    }

    if (genRef.current !== my || !isConnectSessionCurrent(documentGeneration.current)) return; // obsolete: closed, unmounted or session changed; touch nothing
    checkingRef.current = false;
    if (o === "fulfilled" || o === "unsupported") {
      notifyCreditsRefresh();
      // A plan purchase is not a credit grant: plan fulfillment uses plan-specific copy.
      if (o === "fulfilled") toast(planSession ? planOutcomeMessage(o) : outcomeMessage(o));
      // Plan fulfillment runs the caller's continuation when one was supplied (onboarding
      // proceed); packs and continuation-less surfaces close as before.
      if (planSession && completedRef.current) completedRef.current();
      else onCloseRef.current();
      return;
    }

    if (o !== "cancelled") setSettle(o);
    // Inline access-recovery handoff: when the bound confirm exhausts non-fulfilled
    // (pending/transient/refused/expired - never cancelled or signed_out), an inline caller
    // with a continuation gets its ACCESS recovery (the subscription wall's any-plan balance
    // check, which can pass because a webhook already granted the plan). This is ACCESS
    // recovery only: it never marks the modal fulfilled and never claims THIS session paid.
    // An IDENTITY refusal (echoed session/item does not match this checkout) is excluded:
    // it can never be evidence of existing access. Non-inline surfaces keep strict session
    // proof (settle state + explicit retry only).
    if (planSession && inline && completedRef.current && !identityRefusal && planHandoffOutcome(o))
      completedRef.current();
  }, [packSessionId, planSession, inline]);
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const mountRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Focus-restore handoff: restore the invoking CTA on UNMOUNT only.
  // The mount effect below re-runs on mountAttempt (the in-dialog retry), so restore must
  // not live in its cleanup - a retry would yank focus out of the open dialog.
  const returnFocusToRef = useRef(returnFocusTo);
  returnFocusToRef.current = returnFocusTo;
  useEffect(
    () => () => {
      restoreFocusTo(returnFocusToRef.current);
    },
    [],
  );
  useEffect(() => {
    let cancelled = false;
    const generation = documentGeneration.current;
    const current = () => !cancelled && isConnectSessionCurrent(generation);
    const showClosed = () => {
      if (!cancelled) {
        setClosedSession(true);
        mountLoadingRef.current?.(false);
      }
    };
    setClosedSession(false);
    setMountError(false);
    setFrameReady(false);
    mountLoadingRef.current?.(true);
    let loaded = false,
      frame: HTMLIFrameElement | null = null,
      stableTimer: ReturnType<typeof setTimeout> | undefined;
    const ready = () => {
      if (!current() || !loaded || !frame || frame.getBoundingClientRect().height <= 0) return;
      clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        if (current()) {
          setFrameReady(true);
          mountLoadingRef.current?.(false);
        }
      }, 120);
    };
    const onLoad = () => {
      loaded = true;
      ready();
    };
    const ro = new ResizeObserver(ready);
    const mo = new MutationObserver(() => {
      const next = mountRef.current?.querySelector("iframe");
      if (next && next !== frame) {
        frame?.removeEventListener("load", onLoad);
        frame = next;
        loaded = false;
        frame.addEventListener("load", onLoad);
        ro.observe(frame);
      }
    });
    if (mountRef.current) mo.observe(mountRef.current, { childList: true, subtree: true });
    let checkout: { destroy: () => void } | null = null;
    const destroyOwned = () => {
      const owned = checkout;
      checkout = null;
      try {
        owned?.destroy();
      } catch {
        /* local cleanup best effort */
      }
    };
    const unsubscribe = subscribeConnectSessionInvalidation(() => {
      clearTimeout(stableTimer);
      destroyOwned();
      showClosed();
    });
    const binding = checkoutSecretBindingQueue.then(async () => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientSecret));
      const secretKey = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      if (!checkoutSecretGenerations.has(secretKey)) checkoutSecretGenerations.set(secretKey, generation);
      return checkoutSecretGenerations.get(secretKey) === generation;
    });
    checkoutSecretBindingQueue = binding.then(
      () => {},
      () => {},
    );
    (async () => {
      const bound = await binding;
      if (!bound || !current()) {
        showClosed();
        return;
      }

      const { loadStripe } = await import("@stripe/stripe-js");
      if (!current()) {
        showClosed();
        return;
      }

      const stripe = await loadStripe(publishableKey);
      if (!current()) {
        showClosed();
        return;
      }

      if (!stripe) throw new Error("Stripe unavailable");
      const ec = await stripe.initEmbeddedCheckout({
        clientSecret,
        onComplete: () => {
          if (current()) void confirmRef.current();
          else showClosed();
        },
      });
      if (!current()) {
        try {
          ec.destroy();
        } catch {
          /* local cleanup */
        }

        showClosed();
        return;
      }

      checkout = ec;
      if (mountRef.current) ec.mount(mountRef.current);
    })().catch(() => {
      if (cancelled) return;
      if (!isConnectSessionCurrent(generation)) {
        showClosed();
        return;
      }

      setMountError(true);
      mountLoadingRef.current?.(false);
    });
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      mo.disconnect();
      ro.disconnect();
      clearTimeout(stableTimer);
      frame?.removeEventListener("load", onLoad);
      window.removeEventListener("keydown", onKey);
      unsubscribe();
      destroyOwned();
    };
  }, [clientSecret, publishableKey, onClose, mountAttempt]);
  return (
    <div
      role={inline ? "region" : "dialog"}
      aria-modal={inline ? undefined : true}
      aria-label={t("お支払い")}
      aria-busy={!inline && !frameReady && !mountError && !closedSession}
      style={
        inline
          ? { width: "100%" }
          : {
              position: "fixed",
              inset: 0,
              zIndex: 1000,
              background: "rgba(0,0,0,0.65)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 8,
              overflowY: "auto",
            }
      }
    >
      <div
        style={
          inline
            ? { position: "relative", background: "#fff", color: "#000", padding: 4 }
            : {
                position: "relative",
                width: "100%",
                maxWidth: 480,
                maxHeight: "calc(100dvh - 16px)",
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                margin: "auto",
                background: "#fff",
                border: "2px solid #000",
                borderRadius: 0,
                padding: 4,
              }
        }
      >
        {!inline && (
          <button
            type="button"
            ref={closeRef}
            onClick={onClose}
            aria-label={t("決済を閉じる")}
            style={{
              position: "absolute",
              top: 6,
              right: 8,
              zIndex: 2,
              border: "2px solid #000",
              background: "#fff",
              width: 30,
              height: 30,
              fontSize: 18,
              lineHeight: 1,
              cursor: "pointer",
              color: "#000",
            }}
          >
            ×
          </button>
        )}
        <div
          ref={mountRef}
          style={
            closedSession
              ? { display: "none" }
              : inline && !frameReady && !mountError
                ? { visibility: "hidden" }
                : undefined
          }
        />
        {!inline && !frameReady && !mountError && !closedSession && (
          <div
            role="status"
            aria-live="polite"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              minHeight: 144,
              padding: "24px",
              boxSizing: "border-box",
              color: "#000",
              background: "#fff",
            }}
          >
            <span className="chk-loading" style={{ flexWrap: "wrap", justifyContent: "center", textAlign: "center" }}>
              <span className="chk-loading-ticks" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>{t("chk.loading")}</span>
            </span>
          </div>
        )}
        {closedSession && (
          <div role="alert" style={{ padding: 20 }}>
            <p>
              {t(
                "この決済画面は再利用できません。閉じてログインし直し、再度支払う前にプラン、クレジット残高、購入履歴を確認してください。",
              )}
            </p>
            <button className="btn" onClick={onClose}>
              {t("閉じる")}
            </button>
          </div>
        )}
        {mountError && (
          <div role="alert" style={{ padding: 20 }}>
            <p>{t("auth.errNet")}</p>
            <button className="btn" onClick={() => setMountAttempt((a) => a + 1)}>
              {t("srv.retry")}
            </button>
          </div>
        )}
        {settle !== "idle" && (
          // The card is always white with black ink (existing checkout look), so the status
          // block uses the same fixed ink and does not follow the app theme.
          <div
            role="status"
            aria-live="polite"
            style={{
              borderTop: "2px solid #000",
              marginTop: 4,
              padding: "10px 12px",
              fontSize: 13,
              lineHeight: 1.6,
              color: "#000",
              background: "#fff",
            }}
          >
            {settle === "checking" ? t("クレジットの反映を確認しています…") : outcomeMessage(settle)}
            {settle !== "checking" && settle !== "expired" && (
              <div>
                <button
                  type="button"
                  onClick={() => void confirm()}
                  style={{
                    marginTop: 6,
                    border: "2px solid #000",
                    background: "#fff",
                    color: "#000",
                    padding: "4px 10px",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  {t("もう一度確認する")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
