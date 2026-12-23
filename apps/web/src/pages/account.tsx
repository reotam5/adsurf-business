import {
  registerConnectInstance,
  connectSessionGeneration,
  isConnectSessionCurrent,
} from "../connect-session-lifecycle";
import { signOutWithConnect } from "../auth";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  billing,
  StudioError,
  type AccountDeletionFacts,
  type CreatorEarnings,
  type CreatorImpact,
  type CreatorPayoutSummary,
  type CreditHistoryEvent,
  type PayoutStatus,
  type StudioSubscription,
} from "../api";
import { VeilDialog } from "../editor/veil-dialog";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { Globe, Mail, Sun } from "lucide-react";
import { LanguageSelect } from "../language-select";
import { ThemeSelect } from "../theme-select";
import { dateLocale } from "../i18n";

// CRH: credit usage history row label per ledger entry type (unknown types pass through).
function historyLabel(type: string, t: (s: string) => string): string {
  switch (type) {
    case "debit_generation":
      return t("生成の利用");
    case "refund_generation":
      return t("生成の返金");
    case "grant_plan_monthly":
      return t("月額プランのクレジット");
    case "purchase_pack":
      return t("クレジットパックの購入");
    case "grant_pack":
      return t("クレジットパックの付与");
    case "grant_signup_bonus":
      return t("登録ボーナス");
    case "debit_workflow_purchase":
      return t("ワークフローの購入");
    case "recovery_payment":
      return t("未払い分の回収");
    case "adjustment":
    case "adjustment_manual":
      return t("調整");
    default:
      return type;
  }
}

function historyLotLabel(lot: string, t: (s: string) => string): string {
  switch (lot) {
    case "plan":
      return t("プラン");
    case "signup_bonus":
      return t("ボーナス");
    case "pack":
      return t("パック");
    default:
      return lot;
  }
}

// BIL #12 payout status labels: pending_commit/processing/unknown are never success;
// unknown means the provider outcome is unconfirmed, shown as its own state.
// Display-only USD formatter for the payout/earnings surfaces: settlement
// precision is USD MICROS (6 decimals), so min 2 / max 6 fraction digits -
// $25.00 and $2.375 both render exactly and a sub-cent fee is never
// rounded away. Ledger and calculation are untouched (DSN v16.14).
const fmtUsdMicros = (micros: number): string =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(micros / 1000000);

// Conventional 2dp summary display. Where a 2dp value can hide sub-cent
// precision, a VISIBLE rounded marker sits adjacent (DSN case B); actual
// whole-cent transfers carry no marker - they are not rounded.
const fmtUsd2dp = (micros: number): string =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(micros / 1000000);

function payoutStatusLabel(status: PayoutStatus, t: (s: string) => string): string {
  switch (status) {
    case "pending_commit":
      return t("申請受付済み");
    case "processing":
      return t("送金処理中");
    case "unknown":
      return t("結果未確認");
    case "succeeded":
      return t("送金済み");
    case "failed":
      return t("失敗");
    case "reversed":
      return t("取消済み");
    default:
      return status;
  }
}

// EMB: embedded Stripe Connect onboarding/management (inline styles only - independent of
// shared stylesheets). Falls back to the hosted AccountLink when no clientSecret comes back.
// Cache the instance/component across development effect replay. A mounted Stripe
// custom element must not be disconnected and reused: its channel is disposed on
// disconnect. Real DOM removal disposes the element and removes the cache entry.
type ConnectCacheEntry = {
  instance: unknown;
  comp: any;
  generation: number;
  publishableKey: string;
  mode: string;
  leases: Set<object>;
};

const connectComponentCache = new Map<string, ConnectCacheEntry>();
// Document-local SHA-256 session binding retained after component disposal.
// Never retain raw secrets in this ledger or discard bindings on a timer.
const connectSecretGenerations = new Map<string, number>();
let connectSecretBindingQueue: Promise<void> = Promise.resolve();

function EmbeddedConnectModal({
  clientSecret,
  publishableKey,
  mode,
  onboardingUrl,
  onClose,
}: {
  clientSecret: string;
  publishableKey: string;
  mode: "onboarding" | "management";
  onboardingUrl: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mountRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Watchdog: offer the hosted flow if embedded content still fails to size or load.
  // The panel below keeps an initial layout area while Stripe measures its content.
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    // A slow network is not a failed component. Keep the mount in layout so
    // Stripe can finish measuring, even after we offer the hosted alternative.
    const mount = mountRef.current;
    const observer = new ResizeObserver(() => {
      if (mount && mount.getBoundingClientRect().height >= 40) setStalled(false);
    });
    if (mount) observer.observe(mount);
    const timer = window.setTimeout(() => {
      if (!mount || mount.getBoundingClientRect().height < 40) setStalled(true);
    }, 9000);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [clientSecret]);
  useEffect(() => {
    let cancelled = false;
    let attached: ConnectCacheEntry | undefined;
    const lease = {};
    const generation = connectSessionGeneration();
    const mount = mountRef.current;
    // Reclaim synchronously during StrictMode setup, before an old
    // cleanup microtask can dispose the cached component.
    const cached = connectComponentCache.get(clientSecret);
    if (
      cached &&
      cached.generation === generation &&
      cached.publishableKey === publishableKey &&
      cached.mode === mode
    ) {
      attached = cached;
      cached.leases.add(lease);
    }

    const close = () => {
      if (attached && connectComponentCache.get(clientSecret) === attached) connectComponentCache.delete(clientSecret);
      onCloseRef.current();
    };
    // Install keyboard/focus behavior immediately, not after SDK loading.
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    // Serialize reservations in effect-start order, including cancelled
    // effects. Hash completion order cannot let an old secret rebind after
    // logout. Queue closures release their raw input when hashing settles.
    const binding = connectSecretBindingQueue.then(async () => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientSecret));
      const secretKey = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      if (!connectSecretGenerations.has(secretKey)) connectSecretGenerations.set(secretKey, generation);
      return connectSecretGenerations.get(secretKey) === generation;
    });
    connectSecretBindingQueue = binding.then(
      () => {},
      () => {},
    );
    (async () => {
      if (!(await binding) || cancelled || !isConnectSessionCurrent(generation)) return;
      const { loadConnectAndInitialize } = await import("@stripe/connect-js");
      if (cancelled || !isConnectSessionCurrent(generation)) return;
      // Recheck AFTER import: StrictMode replay or another waiter may have
      // created the entry. Creation through cache insertion is synchronous.
      let entry = connectComponentCache.get(clientSecret);
      if (
        entry &&
        (entry.generation !== generation || entry.publishableKey !== publishableKey || entry.mode !== mode)
      ) {
        try {
          entry.comp?.remove?.();
        } catch {
          /* detach best-effort */
        }

        connectComponentCache.delete(clientSecret);
        entry = undefined;
      }

      if (!entry) {
        let initialSessionAvailable = true;
        const instance = loadConnectAndInitialize({
          publishableKey,
          fetchClientSecret: async () => {
            if (!isConnectSessionCurrent(generation)) throw new Error("Stripe Connect session expired");
            if (initialSessionAvailable) {
              initialSessionAvailable = false;
              return clientSecret;
            }

            const { connect } = await billing.creatorConnectLink();
            if (
              !isConnectSessionCurrent(generation) ||
              !connect?.clientSecret ||
              connect.publishableKey !== publishableKey ||
              (connect.embeddedMode === "management" ? "management" : "onboarding") !== mode
            ) {
              throw new Error("Stripe Connect session refresh failed");
            }

            return connect.clientSecret;
          },
        });
        // Register before create: even a create failure remains covered by
        // actual app logout. Modal close/unmount is never an SDK logout.
        registerConnectInstance(instance);
        const comp: any = (instance as any).create(mode === "management" ? "account-management" : "account-onboarding");
        entry = { instance, comp, generation, publishableKey, mode, leases: new Set<object>() };
        connectComponentCache.set(clientSecret, entry);
      }

      attached = entry;
      entry.leases.add(lease);
      const comp = entry.comp;
      if (mode !== "management" && comp?.setOnExit)
        comp.setOnExit(() => {
          if (!cancelled) close();
        });
      if (mount && comp.parentNode !== mount) mount.appendChild(comp as Node);
    })().catch(() => {
      if (!cancelled && isConnectSessionCurrent(generation)) setStalled(true);
    });
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
      const entry = attached;
      entry?.leases.delete(lease);
      // Synchronous StrictMode setup reclaims the entry before this runs.
      // Real unmount/prop change disposes only this unclaimed entry, never
      // a replacement from a newer generation or a different effect.
      queueMicrotask(() => {
        if (entry && entry.leases.size === 0) {
          try {
            entry.comp?.remove?.();
          } catch {
            /* detach best-effort */
          }

          if (connectComponentCache.get(clientSecret) === entry) connectComponentCache.delete(clientSecret);
        }
      });
    };
  }, [clientSecret, publishableKey, mode]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("受取口座の設定")}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0,0,0,0.65)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 8,
        overflowY: "auto",
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: 720,
          minHeight: "min(400px, calc(100dvh - 16px))",
          maxHeight: "calc(100dvh - 16px)",
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
          margin: "auto",
          background: "#fff",
          border: "2px solid #000",
          borderRadius: 0,
          padding: 4,
        }}
      >
        <button
          type="button"
          ref={closeRef}
          onClick={onClose}
          aria-label={t("口座設定を閉じる")}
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
        <div ref={mountRef} />
        {stalled && (
          <div style={{ padding: "32px 20px", textAlign: "center" }}>
            <p style={{ margin: "0 0 16px" }}>
              {t("埋め込み画面を読み込めませんでした。Stripeの設定ページで続きを行えます。")}
            </p>
            {onboardingUrl && (
              <a
                href={onboardingUrl}
                style={{
                  display: "inline-block",
                  border: "2px solid #000",
                  background: "#000",
                  color: "#fff",
                  padding: "10px 20px",
                  textDecoration: "none",
                }}
              >
                {t("設定ページを開く")}
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function AccountPage() {
  const { t } = useTranslation();
  const session = authClient.useSession();
  const user = session.data?.user;
  const [earnings, setEarnings] = useState<CreatorEarnings["creator"] | null>(null);
  const [earningsErr, setEarningsErr] = useState("");
  const [payouts, setPayouts] = useState<CreatorPayoutSummary | null>(null);
  const [payoutsErr, setPayoutsErr] = useState("");
  const [payoutBusy, setPayoutBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [impact, setImpact] = useState<CreatorImpact["impact"] | null>(null);
  const [impactErr, setImpactErr] = useState("");
  const [history, setHistory] = useState<CreditHistoryEvent[] | null>(null);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyErr, setHistoryErr] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);

  // Account deletion: plan section + cancel/delete flows .
  const [plan, setPlan] = useState<StudioSubscription["subscription"] | null>(null);
  const [planErr, setPlanErr] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFacts, setDeleteFacts] = useState<AccountDeletionFacts | null>(null);
  const [deleteFactsErr, setDeleteFactsErr] = useState(false);
  const deleteOpener = useRef<HTMLElement | null>(null);
  const deleteStatusFocus = useRef<HTMLParagraphElement | null>(null);
  const deleteHeadingFocus = useRef<HTMLHeadingElement | null>(null);
  const [deleteBackground, setDeleteBackground] = useState<{
    facts: AccountDeletionFacts | null;
    error: boolean;
  } | null>(null);
  // Presentation only: keep the opener and page height stable while fresh dialog facts load.
  // Keep the connected opener on a failed refresh too; the next open still re-fetches.
  const background =
    deleteBackground && (deleteOpen || !deleteFacts || deleteFactsErr)
      ? deleteBackground
      : { facts: deleteFacts, error: deleteFactsErr };
  const backgroundFacts = background.facts;
  const backgroundFactsErr = background.error;
  const backgroundRenewalCanceled =
    backgroundFacts?.actionMode === "paid_period_end" && backgroundFacts.plan.cancelAtPeriodEnd === true;
  // After the gate split (repair 7), purge-only blockers hold the schedule/
  // execution but never the verified renewal cancel. Only cancel-safety
  // races (plan change) and the interim earnings barrier block a period-end
  // request at admission; all classes still block the immediate path.
  const delPeriodEndMode =
    deleteFacts?.actionMode === "paid_period_end" || deleteFacts?.actionMode === "local_period_end";
  const dialogRenewalCanceled =
    deleteFacts?.actionMode === "paid_period_end" && deleteFacts.plan.cancelAtPeriodEnd === true;
  const delPurgeOnlyBlocked =
    !!deleteFacts &&
    (deleteFacts.blockers.payoutInFlight ||
      deleteFacts.blockers.runsInFlight ||
      deleteFacts.blockers.renderJobsInFlight ||
      deleteFacts.blockers.fontAcquisitionInFlight);
  const [deleteTyped, setDeleteTyped] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFail, setDeleteFail] = useState("");
  // DEL: post-deletion local cleanup has its own confirmed/failed state -
  // the UI never claims browser data is cleared without onsuccess, and a
  // blocked IndexedDB delete surfaces a retry instead of navigating away
  // with saved sounds still on this browser.
  const [deleteScheduledAt, setDeleteScheduledAt] = useState<string | null>(null);
  const backgroundHeld =
    backgroundFacts?.deletion?.state === "pending_period_end" &&
    !!backgroundFacts.deletion.effectiveAt &&
    new Date(backgroundFacts.deletion.effectiveAt) <= new Date() &&
    backgroundFacts.deletion.verificationDelayed === true;
  const backgroundHasRequest =
    backgroundHeld ||
    !!deleteScheduledAt ||
    (backgroundFacts?.deletion?.state === "pending_period_end" && !!backgroundFacts.deletion.effectiveAt) ||
    backgroundFacts?.deletion?.state === "scheduling";
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawFailed, setWithdrawFailed] = useState(false);
  const [withdrawnResult, setWithdrawnResult] = useState<{ verified: boolean; periodEnd: string | null } | null>(null);
  const retryControlFocus = useRef<HTMLButtonElement | null>(null);
  const retryAlertReveal = useRef<HTMLParagraphElement | null>(null);
  const withdrawAttemptEpoch = useRef(0);
  const withdrawResultEpoch = useRef<number | null>(null);
  const withdrawMounted = useRef(false);
  const [withdrawRevealReady, setWithdrawRevealReady] = useState<number | null>(null);
  useEffect(() => {
    withdrawMounted.current = true;
    return () => {
      withdrawMounted.current = false;
      withdrawAttemptEpoch.current += 1;
      withdrawResultEpoch.current = null;
    };
  }, []);
  const withdrawnStatusFocus = useRef<HTMLParagraphElement | null>(null);
  const revealIfClipped = (target: HTMLElement | null) => {
    if (!target?.isConnected) return;
    const rect = target.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const left = viewport?.offsetLeft ?? 0;
    if (
      rect.top < top ||
      rect.bottom > top + (viewport?.height ?? window.innerHeight) ||
      rect.left < left ||
      rect.right > left + (viewport?.width ?? window.innerWidth)
    ) {
      target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
  };
  useEffect(() => {
    // Restore the settled retry control without an unnecessary page jump,
    // then reveal the whole recovery message only if it is clipped.
    if (retryFailed && !retryBusy) {
      retryControlFocus.current?.focus({ preventScroll: true });
      revealIfClipped(retryAlertReveal.current);
    }
  }, [retryBusy, retryFailed]);
  useEffect(() => {
    // A withdrawal's own facts refresh can replace the old request with a
    // lead/CTA above this result. Consume this reveal once, after that
    // refresh settles and React has committed its final layout.
    if (withdrawRevealReady === null || withdrawOpen || !withdrawnResult) return;
    const epoch = withdrawRevealReady;
    setWithdrawRevealReady(null);
    if (!withdrawMounted.current || epoch !== withdrawAttemptEpoch.current || epoch !== withdrawResultEpoch.current)
      return;
    withdrawResultEpoch.current = null;
    const target = withdrawnStatusFocus.current ?? deleteHeadingFocus.current;
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
      revealIfClipped(target);
    }
  }, [withdrawRevealReady, withdrawOpen, withdrawnResult]);

  const loadPlan = () => {
    setPlanErr("");
    billing
      .subscription()
      .then((r) => setPlan(r.subscription))
      .catch(() => setPlanErr("1"));
  };
  useEffect(() => {
    loadPlan();
    billing
      .deletionFacts()
      .then((f) => {
        setDeleteFacts(f);
        if (f.deletion?.state === "pending_period_end") setDeleteScheduledAt(f.deletion.effectiveAt);
      })
      .catch(() => setDeleteFactsErr(true));
  }, []);
  const receiptKey = "adsurf.delete.receipt." + (user?.id ?? "unknown");

  // Tier labels are the configured plan names (node-billing plan-value-policy
  // Starter/Pro/Max); unknown keys render the raw key, never invented naming.
  const planLabel = (key: string | null | undefined): string =>
    key === "plan_intro" ? "Starter" : key === "plan_mid" ? "Pro" : key === "plan_pro" ? "Max" : (key ?? "");
  const formatPlanDate = (iso: string) =>
    new Date(iso).toLocaleDateString(dateLocale(), {
      year: "numeric",
      month: dateLocale().startsWith("ja") ? "numeric" : "short",
      day: "numeric",
    });

  const openDelete = () => {
    deleteOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDeleteBackground({ facts: backgroundFacts, error: backgroundFactsErr });
    setDeleteOpen(true);
    setDeleteTyped("");
    setDeleteFail("");
    setDeleteFacts(null);
    setDeleteFactsErr(false);
    billing
      .deletionFacts()
      .then(setDeleteFacts)
      .catch(() => setDeleteFactsErr(true));
  };

  // DEL: scoped browser-local cleanup after a CONFIRMED account deletion.
  // VED34 SavedSounds live ONLY in the browser (IndexedDB db
  // "video-editor-saved-sounds", store "saved-sounds", key "user-sounds" -
  // browser-global, not per-account) plus in-memory Zustand state. There is
  // no server copy. Returns true ONLY on a confirmed clear (onsuccess, or no
  // IndexedDB at all); onblocked/onerror return false so the caller surfaces
  // a retry and never claims cleared. Hard navigation afterwards drops the
  // in-memory Zustand state with the page.
  // Legacy saved sounds are browser-global, with no trustworthy owner key.
  // Account deletion cannot erase them without risking another account's
  // data. Leave that unscopeable store untouched; revoke the server session.

  const finishSignedOut = async () => {
    await signOutWithConnect().catch(() => {});
    window.location.assign("/");
  };

  const confirmDelete = async () => {
    if (deleteBusy || !deleteFacts || deleteFactsErr) return;
    setDeleteBusy(true);
    setDeleteFail("");
    // Server-minted deletion proof: the RECEIPT chooses the
    // path. If we hold a stored token we go STRAIGHT to the effect call:
    // with a live session it resumes/confirms; after a session revoke it
    // resolves sessionless by exact hash match (deleted:true/already:true).
    // Preparing first would 401 (no session) or 409 (in progress) and
    // strand the stored proof. Only with NO stored token do we prepare
    // (fresh receipt before any effect). We never invent a token; a bare
    // 401 or an error code alone NEVER counts as success.
    try {
      let presented = "";
      let r: Awaited<ReturnType<typeof billing.deleteAccount>> | null = null;
      try {
        presented = localStorage.getItem(receiptKey) ?? "";
      } catch {
        /* storage unavailable */
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!presented) {
          const prep = await billing.prepareDeleteAccount();
          if (prep.deleted) {
            setDeleteBusy(false);
            try {
              localStorage.removeItem(receiptKey);
            } catch {
              /* best effort */
            }

            await finishSignedOut();
            return;
          }

          if (!prep.confirmToken) {
            // An earlier request owns the flow and we hold no receipt for
            // it: we cannot self-confirm (stated limitation). Show the
            // in-progress failure, never a success.
            setDeleteFail("delete_in_progress");
            setDeleteBusy(false);
            billing
              .deletionFacts()
              .then(setDeleteFacts)
              .catch(() => {});
            return;
          }

          presented = prep.confirmToken;
          localStorage.setItem(receiptKey, presented);
          if (localStorage.getItem(receiptKey) !== presented) throw new Error("receipt_persistence_failed");
        }

        try {
          r = await billing.deleteAccount(presented, deleteFacts?.actionMode);
          break;
        } catch (e) {
          if (e instanceof StudioError && e.code === "delete_not_prepared" && attempt === 0) {
            // Stale receipt (rotated by a newer prepare): re-receipt once.
            try {
              localStorage.removeItem(receiptKey);
            } catch {
              /* best effort */
            }

            presented = "";
            continue;
          }

          throw e;
        }
      }

      if (!r) {
        setDeleteFail("generic");
        setDeleteBusy(false);
        billing
          .deletionFacts()
          .then(setDeleteFacts)
          .catch(() => {});
        return;
      }

      // END-OF-PAID-PERIOD variant: the server durably SCHEDULED the
      // deletion; the account stays live until effectiveAt. Copy stays
      // placeholder-keyed until the owner timing reply lands.
      if (r.scheduled === true) {
        setDeleteScheduledAt(r.effectiveAt ?? null);
        setDeleteBusy(false);
        setDeleteOpen(false);
        loadPlan();
        return;
      }

      if (!r.deleted) {
        setDeleteFail("generic");
        setDeleteBusy(false);
        billing
          .deletionFacts()
          .then(setDeleteFacts)
          .catch(() => {});
        return;
      }

      setDeleteBusy(false);
      try {
        localStorage.removeItem(receiptKey);
      } catch {
        /* best effort */
      }

      await finishSignedOut();
    } catch (e) {
      setDeleteFail(e instanceof StudioError ? e.code : "generic");
      setDeleteBusy(false);
      billing
        .deletionFacts()
        .then(setDeleteFacts)
        .catch(() => {});
    }
  };

  // Withdrawal: pre-boundary only, binds to the
  // exact request ID from deletion facts; the server fails closed on any
  // stale/late click and this client never claims success without
  // withdrawn:true. A verified cancellation stays canceled; an unverified
  // one is never claimed. No plan is reactivated either way.
  const confirmWithdraw = async () => {
    if (withdrawBusy || !deleteFacts || deleteFactsErr) return;
    const requestId = deleteFacts?.deletion?.requestId;
    if (!requestId) {
      setWithdrawFailed(true);
      return;
    }

    const attemptEpoch = ++withdrawAttemptEpoch.current;
    withdrawResultEpoch.current = null;
    let withdrawnSucceeded = false;
    setWithdrawRevealReady(null);
    setWithdrawBusy(true);
    setWithdrawFailed(false);
    try {
      const r = await billing.withdrawDeletion(requestId);
      if (r.withdrawn !== true) {
        setWithdrawFailed(true);
      } else {
        withdrawnSucceeded = true;
        withdrawResultEpoch.current = attemptEpoch;
        setWithdrawOpen(false);
        setDeleteScheduledAt(null);
        // Truthful success mapping: the verified-cancellation wording is
        // allowed only on server-verified renewalStopped lineage (state was
        // pending_period_end/done). Withdrawal from a stalled scheduling
        // state can only say the request was withdrawn and the renewal
        // cancellation is not confirmed - no date, no "stays canceled".
        const verified = deleteFacts?.deletion?.renewalStopped === true;
        setWithdrawnResult({
          verified,
          periodEnd: r.effectiveAt ?? (verified ? (deleteFacts?.deletion?.effectiveAt ?? null) : null),
        });
      }
    } catch {
      setWithdrawFailed(true);
    }

    setWithdrawBusy(false);
    billing
      .deletionFacts()
      .then(setDeleteFacts)
      .catch(() => {})
      .finally(() => {
        if (
          withdrawnSucceeded &&
          withdrawMounted.current &&
          attemptEpoch === withdrawAttemptEpoch.current &&
          attemptEpoch === withdrawResultEpoch.current
        )
          setWithdrawRevealReady(attemptEpoch);
      });
    loadPlan();
  };

  // Stalled scheduling retry: re-arms the SAME verified scheduling path on
  // the server (no verification is skipped); success is only the server's
  // scheduled:true, then facts are refetched.
  const confirmRetryStalled = async () => {
    if (retryBusy || !deleteFacts || deleteFactsErr) return;
    const requestId = deleteFacts?.deletion?.requestId;
    if (!requestId) {
      setRetryFailed(true);
      return;
    }

    setRetryBusy(true);
    setRetryFailed(false);
    try {
      const r = await billing.retryStalledDeletion(requestId);
      if (r.scheduled !== true) setRetryFailed(true);
    } catch {
      setRetryFailed(true);
    }

    setRetryBusy(false);
    billing
      .deletionFacts()
      .then(setDeleteFacts)
      .catch(() => {});
  };

  const loadHistory = () => {
    setHistory(null);
    setHistoryErr("");
    setHistoryCursor(null);
    billing
      .history()
      .then((r) => {
        setHistory(r.events);
        setHistoryCursor(r.nextCursor);
      })
      .catch((e) => setHistoryErr(e.message ?? t("履歴を取得できませんでした。")));
  };

  const loadMoreHistory = async () => {
    if (!historyCursor || historyBusy) return;
    setHistoryBusy(true);
    try {
      const r = await billing.history(historyCursor);
      setHistory((prev) => [...(prev ?? []), ...r.events]);
      setHistoryCursor(r.nextCursor);
    } catch (e: any) {
      setHistoryErr(e.message ?? t("履歴を取得できませんでした。"));
    } finally {
      setHistoryBusy(false);
    }
  };

  const formatHistoryDate = (iso: string) =>
    new Date(iso).toLocaleString(dateLocale(), {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

  const loadPayouts = () => {
    setPayoutsErr("");
    billing
      .creatorPayoutSummary()
      .then((r) => setPayouts(r))
      .catch(() => setPayoutsErr("1"));
  };
  const loadEarnings = () => {
    setEarnings(null);
    setEarningsErr("");
    billing
      .creatorEarnings()
      .then((r) => setEarnings(r.creator))
      .catch((e) => setEarningsErr(e.message ?? t("取得できません")));
    billing
      .creatorImpact()
      .then((r) => setImpact(r.impact))
      .catch((e) => setImpactErr(e.message ?? t("取得できません")));
  };

  useEffect(loadEarnings, []);
  useEffect(loadPayouts, []);

  // BIL #12 creator payout request: reserves the WHOLE payable pool on the creator's
  // explicit click (amount choice is not a settled policy server-side). Fail-closed:
  // policyReady=false or an unreadable summary never shows an amount or a request
  // control, and server error codes map to localized copy - never raw English.
  const requestPayout = async () => {
    if (payoutBusy) return;
    setPayoutBusy(true);
    try {
      await billing.creatorRequestPayout();
      toast(t("出金を申請しました。"), false);
      loadPayouts();
      loadEarnings();
    } catch (e) {
      if (e instanceof StudioError) {
        switch (e.code) {
          case "payout_lane_not_configured":
          case "payout_policy_unset":
            toast(t("出金はまだ利用できません。"), true);
            break;
          case "payout_account_not_ready":
            toast(t("受取口座の登録が完了していません。"), true);
            break;
          case "payout_livemode_conflict":
            toast(t("口座モードが一致しません。"), true);
            break;
          case "payout_binding_missing":
            toast(t("受取口座の連携情報が見つかりません。"), true);
            break;
          case "payout_binding_mismatch":
            toast(t("受取口座の連携が最新の状態と一致しません。再度連携を完了してください。"), true);
            break;
          case "payout_nothing_payable":
            toast(t("出金可能な残高がありません。"), true);
            break;
          case "payout_below_minimum":
            toast(t("出金可能額が最低額に達していません。"), true);
            break;
          default:
            toast(t("出金を申請できませんでした。時間をおいて再試行してください。"), true);
        }
      } else toast(t("出金を申請できませんでした。時間をおいて再試行してください。"), true);

      loadPayouts();
    } finally {
      setPayoutBusy(false);
    }
  };
  useEffect(loadHistory, []);

  const [connectEmbedded, setConnectEmbedded] = useState<{
    clientSecret: string;
    publishableKey: string;
    mode: "onboarding" | "management";
    onboardingUrl: string | null;
  } | null>(null);
  // Stable identity: the modal effect depends on onClose; an inline arrow would re-mount
  // the Stripe component on every parent render.
  const closeConnectEmbedded = useCallback(() => setConnectEmbedded(null), []);

  const startConnect = async () => {
    setBusy(true);
    try {
      const { connect } = await billing.creatorConnectLink();
      if (connect?.clientSecret && connect.publishableKey) {
        setConnectEmbedded({
          clientSecret: connect.clientSecret,
          publishableKey: connect.publishableKey,
          mode: connect.embeddedMode === "management" ? "management" : "onboarding",
          onboardingUrl: connect.onboardingUrl ?? null,
        });
        return;
      }

      if (connect?.onboardingUrl) {
        window.location.href = connect.onboardingUrl;
        return;
      }

      toast(t("口座登録を開始できませんでした。"), true);
    } catch (e: any) {
      toast(e.message ?? t("Stripe Connectの開始に失敗しました"), true);
    } finally {
      setBusy(false);
    }
  };

  // Display-only: strip the development-only "(local preview)" tag; stored names untouched.
  const displayName = (user?.name ?? "").replace(/\s*[(（]local preview[)）]/gi, "").trim();
  const initials = (displayName || (user?.email ?? "?")).slice(0, 1).toUpperCase();

  // Payout status uses the live Stripe Connect state only. Stored flags never stand in
  // for a verified status: when Stripe was unreachable (connectStatusLive=false) and an
  // account exists, show an honest status-unavailable state with a retry, never a
  // possibly-stale registered/manage claim.
  const payoutState = !earnings
    ? "loading"
    : !earnings.connectAccountExists
      ? "unregistered"
      : !earnings.connectStatusLive
        ? "unknown"
        : earnings.connectDetailsSubmitted &&
            !earnings.connectRequirementsDue &&
            !earnings.connectRestricted &&
            earnings.connectPayoutsEnabled
          ? "registered"
          : "incomplete";

  // Settled payout-policy minimum: rendered only from the payout summary DTO.
  // The field is pending on the backend summary payload; until it exists the
  // minimum line stays hidden (fail-closed - never a hardcoded amount).
  const payoutMinimumUsdMicros = payouts?.minimumUsdMicros ?? null;

  return (
    <div className="acct">
      <header className="acct-head">
        <h1 className="page-title">{t("アカウント")}</h1>
        <p className="page-sub">{t("アカウント情報とクリエイター収益を管理できます。")}</p>
        <div className="acct-identity">
          <span className="acct-avatar" aria-hidden="true">
            {initials}
          </span>
          <span className="acct-who">
            <span className="acct-name">{displayName}</span>
            <span className="acct-email">{user?.email ?? ""}</span>
          </span>
        </div>
      </header>

      {/* DEL: plan section first  - the account's commercial root state. */}
      <section className="acct-section">
        <h2 className="acct-h2">{t("del.plan.title")}</h2>
        <div className="card acct-plan">
          {planErr ? (
            <p className="acct-error">
              {t("del.plan.unavailable")}{" "}
              <button type="button" className="btn" onClick={loadPlan}>
                {t("再読み込み")}
              </button>
            </p>
          ) : !plan ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "24%", height: 12 }} />
              <span className="acct-skel" style={{ width: "38%", height: 12 }} />
            </div>
          ) : !plan.planKey ? (
            <p className="acct-payout-note">{t("del.plan.none")}</p>
          ) : (
            <>
              <div className="acct-plan-row">
                <span className="acct-plan-name">{planLabel(plan.planKey)}</span>
                <span className={"acct-chip" + (plan.cancelAtPeriodEnd ? "" : " ok")}>
                  {deleteScheduledAt
                    ? t("del.plan.deleteScheduled")
                    : plan.cancelAtPeriodEnd
                      ? t("del.plan.cancelScheduled")
                      : t("del.plan.active")}
                </span>
                {deleteFacts?.deletion?.paymentCleanupStarted && (
                  <span className="acct-dialog-state">{t("del.delete.paymentCleanupIncomplete")}</span>
                )}
                {deleteFacts?.deletion?.verificationDelayed && (
                  <span className="acct-dialog-state">{t("del.delete.verificationDelayed")}</span>
                )}
              </div>
              {plan.activeUntil && (
                <p className="acct-payout-desc">
                  {t("del.plan.periodEnd")}: {formatPlanDate(plan.activeUntil)}
                </p>
              )}
            </>
          )}
        </div>
      </section>

      {payoutState === "unregistered" && (
        <section className="acct-section">
          <h2 className="acct-h2">{t("作品の反響")}</h2>
          <p className="acct-section-desc">{t("あなたの作品への反響")}</p>
          <div className="card acct-earn">
            {impactErr ? (
              <p className="acct-error">
                {t("作品の反響を確認できませんでした。")} {impactErr}
              </p>
            ) : !impact ? (
              <div className="acct-skel-group" aria-label={t("読み込み中…")}>
                <span className="acct-skel" style={{ width: "26%", height: 12 }} />
                <span className="acct-skel" style={{ width: "40%", height: 38 }} />
                <span className="acct-skel" style={{ width: "32%", height: 12 }} />
              </div>
            ) : (
              <div className="acct-metrics">
                <div className="acct-metric acct-metric-primary">
                  <div className="acct-metric-label">{t("閲覧数")}</div>
                  <div className="acct-metric-value">{impact.views.toLocaleString("ja-JP")}</div>
                  <div className="acct-metric-desc">
                    {t("ログイン済みの閲覧者数")}: {impact.viewUsers.toLocaleString("ja-JP")}
                  </div>
                </div>
                <div className="acct-metric">
                  <div className="acct-metric-label">{t("他の人があなたの作品に使ったクレジット")}</div>
                  <div className="acct-metric-value">{impact.usageCredits.toLocaleString("ja-JP")}</div>
                </div>
              </div>
            )}
          </div>
          <p className="acct-earn-explainer">
            {t("計測を開始した2026年11月7日以降の実数です。")} {t("収益の受け取りには、下の受取口座の登録が必要です。")}
          </p>
        </section>
      )}
      <section className="acct-section">
        <h2 className="acct-h2">{t("クリエイター報酬")}</h2>
        <div className="card acct-payout">
          {earnings ? (
            <>
              <p>
                {t("報酬累計")}: {fmtUsd2dp(earnings.grossAccruedUsdMicros)}
              </p>
              <p>
                {t("出金対象")}: {fmtUsd2dp(earnings.availableUsdMicros)}
              </p>
              <p>
                {t("送金手数料累計")}: {fmtUsd2dp(earnings.sendingFeesUsdMicros)}
              </p>
              <p>
                {t("手数料差引後の送金済み額")}: {fmtUsd2dp(earnings.transferredNetUsdMicros)}
              </p>
              <p className="acct-payout-note">{t("送金時に手数料を差し引きます。")}</p>
              <p className="acct-payout-note muted">
                {t("金額は小数点以下2桁の四捨五入表示です（送金額は実際の金額です）。")}
              </p>
              {earnings.payouts?.map((p) => (
                <div key={p.id}>
                  <p>
                    {t("報酬")}: {fmtUsd2dp(p.grossUsdMicros)} / {t("送金手数料")}:{" "}
                    {p.sendingFeeUsdMicros === null ? t("未確定") : fmtUsd2dp(p.sendingFeeUsdMicros)} / {t("差引後")}:{" "}
                    {p.netUsdMicros === null ? t("未確定") : fmtUsd2dp(p.netUsdMicros)}
                  </p>
                </div>
              ))}
            </>
          ) : (
            <p>{earningsErr ? t("報酬を確認できません") : t("読み込み中…")}</p>
          )}
        </div>
      </section>
      <section className="acct-section">
        <h2 className="acct-h2">{t("出金")}</h2>
        <div className="card acct-payout">
          {payoutsErr ? (
            <p className="acct-error">
              {t("出金の状態を確認できませんでした。")}{" "}
              <button type="button" className="btn" onClick={loadPayouts}>
                {t("再読み込み")}
              </button>
            </p>
          ) : !payouts ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "30%", height: 12 }} />
              <span className="acct-skel" style={{ width: "45%", height: 12 }} />
            </div>
          ) : (
            // Amounts and history are shown whenever the summary is readable:
            // the backend ALWAYS returns them, ready or not (HIS v16.10). An
            // unreadable amount is UNKNOWN (未確定), never rendered as zero.
            <>
              <p>
                {t("出金可能額")}:{" "}
                {payouts.payableUsdMicros === null ? t("未確定") : fmtUsd2dp(payouts.payableUsdMicros)}
              </p>
              {payouts.outstandingUsdMicros === null ? (
                <p>
                  {t("処理中の申請")}: {t("未確定")}
                </p>
              ) : payouts.outstandingUsdMicros > 0 ? (
                <p>
                  {t("処理中の申請")}: {fmtUsd2dp(payouts.outstandingUsdMicros)}
                </p>
              ) : null}
              {!payouts.policyReady ? (
                // Owner policy incomplete is a CONFIG state: never invent a
                // minimum, fee, or availability claim. The request path stays
                // unavailable; the history below stays the truth.
                <>
                  <p className="acct-payout-note">
                    {t("出金はまだ利用できません。設定が整い次第、ここで案内します。")}
                  </p>
                  <p className="acct-payout-note">
                    {t(
                      "出金にかかる手数料はすべて報酬から差し引かれる予定です。出金する月は、月の口座維持手数料も含まれます。",
                    )}
                  </p>
                  <p className="acct-payout-note">{t("出金は月末にまとめて行われる予定です。")}</p>
                  {payoutMinimumUsdMicros != null && (
                    <p className="acct-payout-note">
                      {t("出金の最低額は {{amount}} です（手数料を差し引く前の金額）。", {
                        amount: fmtUsd2dp(payoutMinimumUsdMicros),
                      })}
                    </p>
                  )}
                </>
              ) : payouts.schedule === "month_end" ? (
                // Owner-approved month-end cadence: eligible payouts run
                // AUTOMATICALLY at month end - there is NO manual request
                // (the backend refuses one under month_end). A below-minimum
                // balance carries forward to the next month; fees are
                // deducted from rewards, incl. the monthly account fee in a
                // payout month (approved policy, stated as fact).
                <>
                  <p className="acct-payout-note">
                    {t(
                      "出金可能額は、月末にまとめて自動で出金されます。手数料はすべて報酬から差し引かれ、出金する月は月の口座維持手数料も含まれます。",
                    )}
                  </p>
                  <p className="acct-payout-note">
                    {t("月末の時点で出金の最低額に満たない場合、残高は翌月に繰り越されます。")}
                  </p>
                  {payoutMinimumUsdMicros != null && (
                    <p className="acct-payout-note">
                      {t("出金の最低額は {{amount}} です（手数料を差し引く前の金額）。", {
                        amount: fmtUsd2dp(payoutMinimumUsdMicros),
                      })}
                    </p>
                  )}
                </>
              ) : (
                // on_request cadence: manual whole-pool request. An UNKNOWN
                // payable is neither zero nor positive: explicit unknown note,
                // never a false "no balance" and never a request control.
                <>
                  {payoutState !== "registered" ? (
                    <p className="acct-payout-note">{t("出金には受取口座の登録が必要です。")}</p>
                  ) : payouts.payableUsdMicros === null ? (
                    <p className="acct-payout-note">
                      {t("出金可能額を確認できません。時間をおいて再読み込みしてください。")}
                    </p>
                  ) : payouts.payableUsdMicros > 0 ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary acct-payout-cta"
                        disabled={payoutBusy}
                        onClick={requestPayout}
                      >
                        {payoutBusy ? t("処理中…") : t("出金を申請する")}
                      </button>
                      <p className="acct-payout-note">
                        {t("出金可能額の全額を申請します。送金手数料は送金時に確定します。")}
                      </p>
                    </>
                  ) : (
                    <p className="acct-payout-note">{t("出金可能な残高がありません。")}</p>
                  )}
                </>
              )}
              {payouts.payouts.length > 0 && (
                <>
                  <p className="acct-payout-note muted">
                    {t("金額は小数点以下2桁の四捨五入表示です。正確な手数料・繰越は各出金の内訳で確認できます。")}
                  </p>
                  <ul style={{ listStyle: "none", margin: "8px 0", padding: 0 }}>
                    {payouts.payouts.map((p) => (
                      <li key={p.id} style={{ fontSize: 13, padding: "4px 0", borderTop: "1px solid var(--line)" }}>
                        <span className={"acct-chip" + (p.status === "succeeded" ? " ok" : "")}>
                          {payoutStatusLabel(p.status, t)}
                        </span>{" "}
                        {fmtUsd2dp(p.grossUsdMicros)}
                        {" · "}
                        {new Date(p.createdAt).toLocaleString(dateLocale(), {
                          year: "numeric",
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        {p.failureCode && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {p.failureCode}
                          </div>
                        )}
                        <details style={{ marginTop: 4 }}>
                          <summary className="muted" style={{ cursor: "pointer", fontSize: 12 }}>
                            {t("内訳")}
                          </summary>
                          <div style={{ fontSize: 12, marginTop: 4 }}>
                            {t("送金手数料")}:{" "}
                            {p.sendingFeeUsdMicros === null ? t("未確定") : fmtUsdMicros(p.sendingFeeUsdMicros)}
                            {" · "}
                            {t("送金額")}: {p.netUsdMicros === null ? t("未確定") : fmtUsd2dp(p.netUsdMicros)}
                            {p.residualUsdMicros !== null && p.residualUsdMicros > 0 && (
                              <>
                                {" · "}
                                {t("繰越（出金可能額に残ります）")}: {fmtUsdMicros(p.residualUsdMicros)}
                              </>
                            )}
                          </div>
                        </details>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      </section>

      <section className="acct-section">
        <h2 className="acct-h2">{t("受取口座")}</h2>
        <div className="card acct-payout">
          {!earnings && !earningsErr ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "22%", height: 12 }} />
              <span className="acct-skel" style={{ width: "58%", height: 12 }} />
              <span className="acct-skel" style={{ width: "40%", height: 12 }} />
            </div>
          ) : earningsErr ? (
            <p className="acct-error">{t("状態を確認できません")}</p>
          ) : (
            <div className="acct-payout-row">
              <div className="acct-payout-info">
                {payoutState === "registered" ? (
                  <span className="acct-chip ok">{t("登録済み")}</span>
                ) : payoutState === "incomplete" ? (
                  <span className="acct-chip">{t("追加情報が必要です")}</span>
                ) : payoutState === "unknown" ? (
                  <span className="acct-chip">{t("確認できません")}</span>
                ) : (
                  <span className="acct-chip">{t("未登録")}</span>
                )}
                {payoutState === "registered" ? (
                  <p className="acct-payout-heading">{t("受取口座が登録されています")}</p>
                ) : payoutState === "unregistered" ? (
                  <p className="acct-payout-heading">{t("Stripeで受取口座を登録")}</p>
                ) : null}
                <p className="acct-payout-desc">
                  {payoutState === "registered"
                    ? t("登録済みの受取口座と振込設定を管理できます。")
                    : payoutState === "incomplete"
                      ? t("Stripeで必要な情報を登録してください。")
                      : payoutState === "unknown"
                        ? t("受取口座の状態を確認できませんでした。")
                        : t("Stripeで受取口座を登録して、利用報酬の収益を受け取れるようにしましょう。")}
                </p>
                <p className="acct-payout-note">
                  {payoutState === "unknown"
                    ? t("時間をおいて再読み込みしてください。")
                    : payouts?.policyReady === true
                      ? payouts.schedule === "month_end"
                        ? t("出金は月末に自動で行われます。受取口座の登録・確認はここで行えます。")
                        : t("出金の申請は上の「出金」セクションから行えます。")
                      : t("現在、出金は利用できません。")}
                </p>
              </div>
              {payoutState === "unknown" ? (
                <button className="btn acct-payout-cta" onClick={loadEarnings}>
                  {t("再読み込み")}
                </button>
              ) : (
                <button className="btn btn-primary acct-payout-cta" onClick={startConnect} disabled={busy}>
                  {busy
                    ? t("処理中…")
                    : payoutState === "registered"
                      ? t("受取口座・振込設定を管理")
                      : payoutState === "incomplete"
                        ? t("登録を完了する")
                        : t("Stripeで受取口座を登録")}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="acct-section">
        <h2 className="acct-h2">{t("クレジット利用履歴")}</h2>
        <p className="acct-section-desc">{t("確定したクレジットの増減です。")}</p>
        <div className="card acct-hist">
          {historyErr ? (
            <p className="acct-error">
              {t("履歴を取得できませんでした。")} {historyErr}
            </p>
          ) : !history ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "40%", height: 12 }} />
              <span className="acct-skel" style={{ width: "70%", height: 12 }} />
              <span className="acct-skel" style={{ width: "55%", height: 12 }} />
            </div>
          ) : history.length === 0 ? (
            <p className="acct-hist-empty">{t("まだ履歴がありません。")}</p>
          ) : (
            <>
              <ul className="acct-hist-list">
                {history.map((e) => (
                  <li className="acct-hist-row" key={e.id}>
                    <span className="acct-hist-when">{formatHistoryDate(e.occurredAt)}</span>
                    <span className="acct-hist-label">
                      {historyLabel(e.type, t)}
                      {e.model && <span className="acct-hist-model">{e.model}</span>}
                      {Object.keys(e.lots).length > 1 && (
                        <span className="acct-hist-lots">
                          {Object.entries(e.lots)
                            .map(([lot, n]) => `${historyLotLabel(lot, t)} ${n > 0 ? "+" : ""}${n}`)
                            .join(" / ")}
                        </span>
                      )}
                    </span>
                    <span className={"acct-hist-amt" + (e.credits > 0 ? " pos" : "")}>
                      {e.credits > 0 ? "+" : ""}
                      {e.credits}
                    </span>
                  </li>
                ))}
              </ul>
              {historyCursor && (
                <button type="button" className="btn acct-hist-more" onClick={loadMoreHistory} disabled={historyBusy}>
                  {historyBusy ? t("読み込み中…") : t("もっと見る")}
                </button>
              )}
            </>
          )}
        </div>
      </section>

      <section className="acct-section">
        <h2 className="acct-h2">{t("アカウント設定")}</h2>
        <div className="card acct-settings">
          <div className="acct-setting">
            <Mail size={20} strokeWidth={1.8} />
            <span className="acct-setting-text">
              <span className="acct-setting-label">{t("メールアドレス")}</span>
              <span className="acct-setting-desc">{user?.email ?? ""}</span>
            </span>
          </div>
          <div className="acct-setting">
            <Globe size={20} strokeWidth={1.8} />
            <span className="acct-setting-text">
              <span className="acct-setting-label">{t("言語")}</span>
              <span className="acct-setting-desc">{t("アプリの表示言語を選択できます。")}</span>
            </span>
            <LanguageSelect />
          </div>
          <div className="acct-setting">
            <Sun size={20} strokeWidth={1.8} />
            <span className="acct-setting-text">
              <span className="acct-setting-label">{t("外観")}</span>
              <span className="acct-setting-desc">{t("ライト・ダーク・システムから選べます。")}</span>
            </span>
            <ThemeSelect />
          </div>
        </div>
      </section>

      {connectEmbedded && (
        <EmbeddedConnectModal
          clientSecret={connectEmbedded.clientSecret}
          publishableKey={connectEmbedded.publishableKey}
          mode={connectEmbedded.mode}
          onboardingUrl={connectEmbedded.onboardingUrl}
          onClose={closeConnectEmbedded}
        />
      )}

      <footer className="acct-legal">
        <h2 className="acct-legal-title">{t("法的情報")}</h2>
        <nav>
          <a href="/legal/terms">{t("利用規約")}</a>
          <a href="/legal/privacy">{t("プライバシーポリシー")}</a>
          <a href="/legal/tokusho">{t("特定商取引法に基づく表記")}</a>
        </nav>
      </footer>

      {/* DEL: destructive entry last on the page . */}
      <section className="acct-section">
        <h2 ref={deleteHeadingFocus} tabIndex={-1} className="acct-h2 acct-delete-focus-fallback">
          {t("del.delete.title")}
        </h2>
        <div className={backgroundHeld ? "card acct-delete acct-delete-held" : "card acct-delete"}>
          {backgroundFactsErr ? (
            <p className="acct-dialog-state">{t("del.delete.factsUnavailable")}</p>
          ) : !backgroundFacts ? (
            <p className="acct-dialog-state">{t("del.delete.checking")}</p>
          ) : backgroundFacts.actionMode === "blocked" ? (
            <p ref={deleteStatusFocus} tabIndex={-1} role="status" className="acct-dialog-state acct-delete-status">
              {t("del.delete.verificationRequired")}
            </p>
          ) : (
            <>
              {!backgroundHasRequest && (
                <p className="acct-payout-desc">
                  {t(
                    backgroundRenewalCanceled
                      ? backgroundFacts.plan.activeUntil
                        ? "del.delete.descCanceled"
                        : "del.delete.descCanceledNoDate"
                      : backgroundFacts?.actionMode === "paid_period_end"
                        ? backgroundFacts.plan.activeUntil
                          ? "del.delete.desc"
                          : "del.delete.descNoDate"
                        : backgroundFacts?.actionMode === "local_period_end"
                          ? backgroundFacts.plan.activeUntil
                            ? "del.delete.descLocal"
                            : "del.delete.descLocalNoDate"
                          : "del.delete.descNone",
                    {
                      periodEnd: backgroundFacts.plan.activeUntil
                        ? formatPlanDate(backgroundFacts.plan.activeUntil)
                        : "",
                    },
                  )}
                </p>
              )}
              {backgroundFacts?.deletion?.paymentCleanupStarted && (
                <p className="acct-dialog-state">
                  {t(backgroundHeld ? "del.delete.paymentCleanupHeld" : "del.delete.paymentCleanupIncomplete")}
                </p>
              )}
              {backgroundFacts?.deletion?.verificationDelayed && !backgroundHeld && (
                <p className="acct-dialog-state">{t("del.delete.verificationDelayed")}</p>
              )}
              {backgroundHeld ? (
                <p className="acct-dialog-state">
                  {t(
                    backgroundFacts.deletion?.holdCode === "delete_earnings_unresolved"
                      ? "del.delete.heldEarnings"
                      : backgroundFacts.deletion?.holdCode === "delete_content_verification_required" ||
                          backgroundFacts.deletion?.holdCode === "delete_shared_client_verification_required"
                        ? "del.delete.heldReview"
                        : "del.delete.held",
                  )}
                </p>
              ) : deleteScheduledAt ||
                (backgroundFacts?.deletion?.state === "pending_period_end" && backgroundFacts.deletion.effectiveAt) ? (
                <>
                  <p className="acct-dialog-state">
                    {t("del.delete.scheduled")}{" "}
                    {formatPlanDate(deleteScheduledAt ?? backgroundFacts?.deletion?.effectiveAt ?? "")}
                  </p>
                  {backgroundFacts?.deletion?.withdrawEligible === true && (
                    <button
                      type="button"
                      className="btn"
                      disabled={withdrawBusy}
                      onClick={() => {
                        setWithdrawFailed(false);
                        setWithdrawOpen(true);
                      }}
                    >
                      {t("del.withdraw.cta")}
                    </button>
                  )}
                </>
              ) : backgroundFacts?.deletion?.state === "scheduling" ? (
                <>
                  <p className="acct-dialog-state">
                    {t(
                      backgroundFacts.deletion.schedulingStalled
                        ? "del.delete.schedulingStalled"
                        : "del.delete.scheduling",
                    )}
                  </p>
                  {backgroundFacts.deletion.schedulingStalled && (
                    <>
                      <button
                        ref={retryControlFocus}
                        type="button"
                        className="btn"
                        disabled={retryBusy}
                        onClick={confirmRetryStalled}
                      >
                        {t("del.delete.retryStalled")}
                      </button>
                      {retryFailed && (
                        <p ref={retryAlertReveal} role="alert" className="acct-dialog-state">
                          {t("del.delete.retryStalledFailed")}
                        </p>
                      )}
                      {backgroundFacts.deletion.withdrawEligible === true && (
                        <button
                          type="button"
                          className="btn"
                          disabled={withdrawBusy}
                          onClick={() => {
                            setWithdrawFailed(false);
                            setWithdrawOpen(true);
                          }}
                        >
                          {t("del.withdraw.cta")}
                        </button>
                      )}
                    </>
                  )}
                </>
              ) : (
                <button type="button" className="btn acct-delete-cta" onClick={openDelete}>
                  {t(
                    backgroundRenewalCanceled
                      ? "del.delete.ctaCanceled"
                      : backgroundFacts?.actionMode === "paid_period_end"
                        ? "del.delete.cta"
                        : "del.delete.ctaNone",
                  )}
                </button>
              )}
            </>
          )}
          {/* Invariant: a verified renewalStopped lineage WITHOUT a date
              still falls to the unconfirmed variant. We never render a
              date-less "your renewal is canceled" claim; under-claiming is
              truthful (the account is intact) and the next facts reload
              re-renders with the verified date. */}
          {withdrawnResult && (
            <p ref={withdrawnStatusFocus} role="status" tabIndex={-1} className="acct-dialog-state">
              {withdrawnResult.verified && withdrawnResult.periodEnd
                ? t("del.withdraw.success", { periodEnd: formatPlanDate(withdrawnResult.periodEnd) })
                : t("del.withdraw.successUnconfirmed")}
            </p>
          )}
        </div>
      </section>

      {withdrawOpen && (
        <VeilDialog
          accountLayout
          label={t("del.withdraw.title")}
          onClose={() => (withdrawBusy ? undefined : setWithdrawOpen(false))}
        >
          <div className="acct-dialog">
            <div className="acct-dialog-scroll">
              <p className="acct-dialog-body">
                {(() => {
                  const d = deleteFacts?.deletion;
                  return d?.renewalStopped === true && d.effectiveAt
                    ? t("del.withdraw.body", { periodEnd: formatPlanDate(d.effectiveAt) })
                    : t("del.withdraw.bodyUnconfirmed");
                })()}
              </p>
              {withdrawFailed && <p className="acct-dialog-state">{t("del.withdraw.failed")}</p>}
            </div>
            <div className="acct-dialog-actions">
              <button type="button" className="btn" disabled={withdrawBusy} onClick={() => setWithdrawOpen(false)}>
                {t("del.back")}
              </button>
              <button
                type="button"
                className="btn acct-delete-confirm"
                disabled={withdrawBusy}
                onClick={confirmWithdraw}
              >
                {withdrawBusy ? t("処理中…") : t("del.withdraw.confirm")}
              </button>
            </div>
          </div>
        </VeilDialog>
      )}

      {deleteOpen && (
        <VeilDialog
          accountLayout
          restoreFocusRef={deleteOpener}
          fallbackFocusRef={deleteStatusFocus}
          finalFallbackFocusRef={deleteHeadingFocus}
          label={t("del.delete.title")}
          onClose={() => (deleteBusy ? undefined : setDeleteOpen(false))}
        >
          <div className="acct-dialog">
            <h3 className="acct-dialog-title">{t("del.delete.dialogTitle")}</h3>
            <div className="acct-dialog-scroll">
              {deleteFactsErr ? (
                <p className="acct-dialog-state">{t("del.delete.factsUnavailable")}</p>
              ) : !deleteFacts ? (
                <p className="acct-dialog-body">{t("読み込み中…")}</p>
              ) : (
                <>
                  {
                    // Disclosure visibility mirrors can-proceed: only a genuine
                    // cannot-proceed (blocked mode or plan change in flight)
                    // hides the lead/date/consequences. Purge-only holds in a
                    // period-end mode still schedule, so the user must see
                    // exactly what they are confirming.
                    deleteFacts.actionMode === "blocked" || deleteFacts.blockers.planChangeInFlight ? (
                      !deleteFacts.deletion || deleteFacts.deletion.state === "prepared" ? (
                        <p className="acct-dialog-state">{t("del.cons.blockedPreview")}</p>
                      ) : null
                    ) : (
                      <>
                        <p className="acct-dialog-body acct-dialog-timing">
                          {t(
                            dialogRenewalCanceled
                              ? deleteFacts.plan.activeUntil
                                ? "del.cons.timingCanceled"
                                : "del.cons.timingCanceledNoDate"
                              : deleteFacts.actionMode === "paid_period_end"
                                ? deleteFacts.plan.activeUntil
                                  ? "del.cons.timingLead"
                                  : "del.cons.timingLeadNoDate"
                                : deleteFacts.actionMode === "local_period_end"
                                  ? deleteFacts.plan.activeUntil
                                    ? "del.cons.timingLocalLead"
                                    : "del.cons.timingLocalLeadNoDate"
                                  : "del.cons.timingNone",
                            {
                              periodEnd: deleteFacts.plan.activeUntil
                                ? formatPlanDate(deleteFacts.plan.activeUntil)
                                : "",
                            },
                          )}
                        </p>
                        {(deleteFacts.actionMode === "paid_period_end" ||
                          deleteFacts.actionMode === "local_period_end") &&
                          !!deleteFacts.plan.activeUntil && (
                            <p className="acct-dialog-body acct-dialog-effect-date">
                              {t("del.cons.effectDate", {
                                periodEnd: deleteFacts.plan.activeUntil
                                  ? formatPlanDate(deleteFacts.plan.activeUntil)
                                  : "",
                              })}
                            </p>
                          )}
                        <>
                          <p className="acct-dialog-scrollhint">{t("del.delete.scrollDetails")}</p>
                          <ul className="acct-dialog-list">
                            <li>{t("del.cons.account")}</li>
                            <li>{t("del.cons.content")}</li>
                            <li>{t("del.cons.copies")}</li>
                            <li>{t("del.cons.paymentMethods")}</li>
                            <li>{t("del.cons.records")}</li>
                            <li>{t("del.cons.retainedIds")}</li>
                            <li>{t("del.cons.browserStorage")}</li>
                            {deleteFacts.earnings.receivingAccountRegistered && (
                              <li>
                                <strong>{t("del.cons.creatorTitle")}</strong>
                                <p>{t("del.cons.creatorRetained")}</p>
                                <p>{t("del.cons.creatorSessions")}</p>
                              </li>
                            )}
                          </ul>
                        </>
                      </>
                    )
                  }
                  {!delPeriodEndMode && deleteFacts.earnings.deletionEligibility !== "clear" ? (
                    <p className="acct-dialog-state">
                      {t(
                        deleteFacts.earnings.deletionEligibility === "unresolved"
                          ? "del.blocked.earnings"
                          : "del.blocked.earningsUnverifiable",
                      )}
                    </p>
                  ) : deleteFacts.blockers.planChangeInFlight ? (
                    <p className="acct-dialog-state">{t("del.blocked.planChange")}</p>
                  ) : !delPeriodEndMode && deleteFacts.blockers.payoutInFlight ? (
                    <p className="acct-dialog-state">{t("del.blocked.payout")}</p>
                  ) : !delPeriodEndMode && deleteFacts.blockers.runsInFlight ? (
                    <p className="acct-dialog-state">{t("del.blocked.runs")}</p>
                  ) : !delPeriodEndMode && deleteFacts.blockers.renderJobsInFlight ? (
                    <p className="acct-dialog-state">{t("del.blocked.renderJobs")}</p>
                  ) : !delPeriodEndMode && deleteFacts.blockers.fontAcquisitionInFlight ? (
                    <p className="acct-dialog-state">{t("del.blocked.fontAcquire")}</p>
                  ) : (
                    <>
                      <p className="acct-dialog-body">
                        {t("del.delete.typePrompt", { phrase: t("del.confirmPhrase") })}
                      </p>
                      <input
                        className="acct-dialog-input"
                        value={deleteTyped}
                        onChange={(e) => setDeleteTyped(e.target.value)}
                        disabled={deleteBusy}
                        aria-label={t("del.delete.typePrompt", { phrase: t("del.confirmPhrase") })}
                      />
                    </>
                  )}
                  {deleteFail && (
                    <p className="acct-dialog-state">
                      {t(
                        deleteFail === "delete_payment_cleanup_incomplete"
                          ? "del.delete.paymentCleanupIncomplete"
                          : deleteFail === "delete_plan_change_in_progress"
                            ? "del.blocked.planChange"
                            : deleteFail === "delete_payout_in_progress"
                              ? "del.blocked.payout"
                              : deleteFail === "delete_runs_in_progress"
                                ? "del.blocked.runs"
                                : deleteFail === "delete_render_jobs_in_progress"
                                  ? "del.blocked.renderJobs"
                                  : deleteFail === "delete_font_acquire_in_progress"
                                    ? "del.blocked.fontAcquire"
                                    : deleteFail === "delete_billing_operation_pending"
                                      ? "del.delete.cancelPending"
                                      : deleteFail === "delete_checkout_in_progress"
                                        ? "del.blocked.checkout"
                                        : deleteFail === "delete_earnings_unresolved"
                                          ? "del.blocked.earnings"
                                          : deleteFail === "delete_attribution_anchor_unready"
                                            ? "del.blocked.anchor"
                                            : deleteFail === "delete_obligations_pending"
                                              ? "del.blocked.obligations"
                                              : deleteFail === "delete_usage_unsettled"
                                                ? "del.blocked.usage"
                                                : deleteFail === "delete_connect_creation_unverified"
                                                  ? "del.blocked.connect"
                                                  : "del.delete.failed",
                      )}
                    </p>
                  )}
                  {deleteScheduledAt && (
                    <p className="acct-dialog-state">
                      {t("del.delete.scheduled")} {formatPlanDate(deleteScheduledAt)}
                    </p>
                  )}
                </>
              )}
            </div>
            <div className="acct-dialog-actions">
              <button type="button" className="btn" disabled={deleteBusy} onClick={() => setDeleteOpen(false)}>
                {t("del.back")}
              </button>
              {deleteFacts && deleteFacts.actionMode !== "blocked" && !deleteFacts.blockers.planChangeInFlight && (
                <button
                  type="button"
                  className="btn acct-delete-confirm"
                  disabled={
                    deleteBusy ||
                    !deleteFacts ||
                    deleteFactsErr ||
                    (!delPeriodEndMode && deleteFacts?.earnings.deletionEligibility !== "clear") ||
                    (!delPeriodEndMode && delPurgeOnlyBlocked) ||
                    deleteTyped !== t("del.confirmPhrase")
                  }
                  onClick={confirmDelete}
                >
                  {deleteBusy
                    ? t("処理中…")
                    : t(
                        dialogRenewalCanceled
                          ? "del.delete.ctaCanceled"
                          : deleteFacts?.actionMode === "paid_period_end"
                            ? "del.delete.confirm"
                            : "del.delete.ctaNone",
                      )}
                </button>
              )}
            </div>
          </div>
        </VeilDialog>
      )}
    </div>
  );
}
