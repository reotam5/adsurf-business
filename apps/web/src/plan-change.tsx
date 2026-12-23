import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { billing, StudioError, type PlanChange } from "./api";
import { BillingResponseError, qualifyPlanChange } from "./billing-response";
import { useModalKeyboard } from "./modal-focus";
import { PLAN_LABELS } from "./plan-card";

// Plan-change quote review + confirm + reconcile dialog.
// Money facts come only from the server quote DTO; the client does no price math.
// Pending/held/provider states are never presented as success, and reconcile only
// re-fetches status - it never re-confirms the change.

type Phase = "quoting" | "review" | "working" | "pending" | "scheduled" | "finalized" | "expired" | "error";

const planName = (key: string) => PLAN_LABELS[key] ?? key;

const usd = (minor: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: minor % 100 ? 2 : 0,
  }).format(minor / 100);

const fmtDate = (unixSeconds: number, ja: boolean) =>
  new Intl.DateTimeFormat(ja ? "ja-JP" : "en-US", { dateStyle: "medium", timeZone: "UTC" }).format(unixSeconds * 1000) +
  " UTC";

// Known server codes get localized copy; anything else falls back to the generic
// failure line. Server semantics are described, never extended.
const errorCopy = (e: unknown, t: (k: string) => string): string => {
  if (e instanceof BillingResponseError) return t("購入情報を確認できません。");
  if (e instanceof StudioError) {
    switch (e.code) {
      case "plan_changes_disabled":
        return t("プラン変更はまだ利用できません。");
      case "plan_change_same_tier":
        return t("現在と同じプランです。");
      case "plan_change_price_direction_conflict":
        return t("この変更は現在の価格条件では受け付けられません。状態を確認してください。");
      case "plan_change_already_pending":
        return t("別のプラン変更が進行中です。状態を確認してください。");
      case "plan_change_conflict":
        return t("現在のプラン状態では変更できません。状態を確認してください。");
      case "plan_change_unpaid_or_unsupported":
        return t("現在のお支払い状態では変更できません。");
      case "plan_change_offer_unavailable":
        return t("このプランは現在選択できません。");
      case "plan_change_quote_stale":
        return t("見積もりの有効期限が切れました。もう一度確認してください。");
      case "plan_change_quote_confirmation_mismatch":
        return t("見積もりが変わりました。内容を確認し直してください。");
      case "plan_change_not_found":
        return t("変更リクエストが見つかりません。もう一度やり直してください。");
    }
  }

  return t("変更を完了できませんでした。状態を確認してください。");
};

// In-flight request persistence, scoped to authenticated user + target + interval.
// Survives reload/reopen so the SAME server request is recovered (reconcile by id, or
// idempotent re-quote by requestKey) instead of a fresh random key leaving the old row
// locked. Cleared only on a terminal server status or a confirmed abandon.
type StoredReq = { requestKey: string; requestId?: string };

const storeKey = (userId: string, targetKey: string, interval: string) =>
  `planChange:${userId}:${targetKey}:${interval}`;

const readStored = (key: string): StoredReq | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredReq;
    return typeof v?.requestKey === "string" && v.requestKey ? v : null;
  } catch {
    return null;
  }
};

const writeStored = (key: string, v: StoredReq) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable: in-memory only */
  }
};

const clearStored = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
};

export function PlanChangeDialog(props: {
  targetKey: string;
  interval: "month" | "year";
  userId: string; // authenticated user scoping for request persistence
  samePlanHint?: boolean; // caller knows target plan === current plan: interval-switch copy (interval presentation)
  // inFlight=true when closing while a confirm/reconcile outcome is still unverified:
  // the parent must keep change controls disabled until the server declares the result
  // for THIS request (requestId), reconciled by identity - never inferred from absence.
  onClose: (inFlight?: boolean, requestId?: string) => void;
  onSettled: () => void; // finalized or scheduled: parent refreshes balance/plan/catalog
}) {
  const { t, i18n } = useTranslation();
  const ja = i18n.language.startsWith("ja");
  const [phase, setPhase] = useState<Phase>("quoting");
  const [change, setChange] = useState<PlanChange | null>(null);
  const [error, setError] = useState("");
  const persistKey = props.userId ? storeKey(props.userId, props.targetKey, props.interval) : "";
  const stored = useRef<StoredReq | null>(persistKey ? readStored(persistKey) : null);
  const requestKey = useRef<string>(stored.current?.requestKey ?? crypto.randomUUID());
  const confirmAttempted = useRef(false); // once true: reconcile only, never re-confirm
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  // Phase comes ONLY from the server change row status. Ephemeral result statuses from
  // confirm/reconcile responses never override the row; finalized is the only applied state.
  const apply = (c: PlanChange) => {
    if (!alive.current) return;
    setChange(c);
    if (persistKey) writeStored(persistKey, { requestKey: requestKey.current, requestId: c.requestId });
    if (c.status === "finalized") {
      if (persistKey) clearStored(persistKey);
      setPhase("finalized");
      props.onSettled();
      return;
    }

    if (c.status === "scheduled") {
      if (persistKey) clearStored(persistKey);
      setPhase("scheduled");
      props.onSettled();
      return;
    }

    if (c.status === "expired") {
      if (persistKey) clearStored(persistKey);
      setPhase("expired");
      return;
    }

    // A prepared row after a confirm attempt is an unknown result: reconcile only.
    if (c.status === "prepared" && !confirmAttempted.current) {
      setPhase("review");
      return;
    }

    // provider_pending, held, verified, verified_awaiting_fulfillment, prepared-after-confirm.
    setPhase("pending");
  };

  const quote = async () => {
    setPhase("quoting");
    setError("");
    if (persistKey) writeStored(persistKey, { requestKey: requestKey.current, requestId: stored.current?.requestId });
    try {
      const r = await billing.planChangeQuote(requestKey.current, props.targetKey, props.interval);
      apply(
        qualifyPlanChange(r.change, {
          targetPlan: props.targetKey,
          interval: props.interval,
          requestId: change?.requestId ?? stored.current?.requestId,
        }),
      );
    } catch (e) {
      if (alive.current) {
        setError(errorCopy(e, t));
        setPhase("error");
      }
    }
  };

  const reconcile = async (requestId: string) => {
    try {
      const r = await billing.planChangeReconcile(requestId);
      apply(qualifyPlanChange(r.change, { requestId, targetPlan: props.targetKey, interval: props.interval }));
    } catch (e) {
      if (alive.current) {
        setError(errorCopy(e, t));
        setPhase("error");
      }
    }
  };

  // Mount: recover a stored in-flight request (reconcile is authoritative; a stored key
  // without an id re-quotes idempotently), otherwise start a fresh quote.
  useEffect(() => {
    const s = stored.current;
    if (s?.requestId) {
      setPhase("quoting");
      void reconcile(s.requestId);
    } else void quote();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, []);

  const confirm = async () => {
    if (!change || confirmAttempted.current || change.amountDueMinor === null) return;
    confirmAttempted.current = true;
    setPhase("working");
    try {
      const r = await billing.planChangeConfirm(
        change.requestId,
        change.kind === "upgrade" ? change.amountDueMinor : undefined,
      );
      apply(
        qualifyPlanChange(r.change, {
          requestId: change.requestId,
          targetPlan: props.targetKey,
          interval: props.interval,
        }),
      );
    } catch {
      // Network loss after confirm: outcome unknown. Never re-confirm - reconcile once to
      // discover the real state; if that also fails, park in pending (manual status check).
      if (!alive.current) return;
      try {
        const r = await billing.planChangeReconcile(change.requestId);
        apply(
          qualifyPlanChange(r.change, {
            requestId: change.requestId,
            targetPlan: props.targetKey,
            interval: props.interval,
          }),
        );
      } catch {
        if (alive.current) setPhase("pending");
      }
    }
  };

  const checkStatus = async () => {
    if (!change) return;
    setPhase("working");
    await reconcile(change.requestId);
  };

  // Re-quote after expiry or a quotable error: fresh request key, stored in-flight state
  // cleared, never a re-confirm (confirmAttempted stays latched only within one attempt).
  const requote = () => {
    confirmAttempted.current = false;
    if (persistKey) clearStored(persistKey);
    stored.current = null;
    requestKey.current = crypto.randomUUID();
    setChange(null);
    void quote();
  };

  // Leaving the review abandons the prepared quote so it cannot be confirmed later by
  // accident. The stored request is cleared only when the abandon is confirmed; if the
  // call never lands, the row is still live and a reopen must recover it.
  const close = () => {
    if (phase === "review" && change) {
      const requestId = change.requestId,
        key = persistKey;
      void (async () => {
        try {
          await billing.planChangeAbandon(requestId);
          if (key) clearStored(key);
        } catch {
          /* still live; keep stored for recovery */
        }
      })();
    }

    props.onClose(phase === "working" || phase === "pending", change?.requestId);
  };

  // Full keyboard flow (keyboard access): initial focus, Tab containment, Escape through close()
  // (preserving the review-phase quote abandon), opener focus return on unmount.
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalKeyboard(dialogRef, close);

  // Server decides kind in the quote DTO; before it lands we show no kind-specific copy.
  const target = planName(props.targetKey);
  // Interval-switch presentation (billing controls): the billing interval is an attribute
  // of the subscription, not a different plan. Same-plan dialogs title as an interval
  // change, show current -> target interval, and name the interval in result states.
  // Server truth decides: once the quote DTO lands, same-plan copy keys off the SERVER's
  // current/target plan pair (billing controls). The caller's samePlanHint only leads before
  // that; a hint/server mismatch always falls back to the server pair (plan-change copy).
  const samePlan = change ? change.currentPlan === change.targetPlan : props.samePlanHint === true;
  const fromInterval: "month" | "year" = (change?.interval ?? props.interval) === "year" ? "month" : "year"; // server rejects identical pairs (plan_change_same_tier, plan-change-policy.ts), so a successful quote proves current = opposite of target; never trust stale props
  const intervalLabel = (i: "month" | "year") => t(i === "year" ? "年払い" : "月払い");
  const title = samePlan ? t("支払い間隔の変更") : t("プラン変更の確認");

  return (
    <div
      ref={dialogRef}
      className="purchase-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={title}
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
        className="purchase-dialog-panel"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: 560,
          maxHeight: "calc(100dvh - 16px)",
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
          margin: "auto",
          background: "#fff",
          border: "2px solid #000",
          padding: 16,
          color: "#000",
        }}
      >
        <button
          type="button"
          onClick={close}
          aria-label={t("閉じる")}
          style={{
            position: "absolute",
            top: 6,
            right: 8,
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
        <h2 style={{ margin: "0 36px 8px 0", fontSize: 18 }}>{title}</h2>

        {phase === "quoting" && <p style={{ fontSize: 13 }}>{t("見積もりを確認しています…")}</p>}

        {phase === "review" && change && (
          <>
            <dl style={{ fontSize: 13, lineHeight: 1.8, margin: "0 0 12px" }}>
              {samePlan ? (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <dt>{t("プラン")}</dt>
                    <dd style={{ margin: 0 }}>{target}</dd>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <dt>{t("支払い間隔")}</dt>
                    <dd style={{ margin: 0, fontWeight: 700 }}>
                      {intervalLabel(fromInterval)} → {intervalLabel(change.interval)}
                    </dd>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <dt>{t("新しいプラン")}</dt>
                    <dd style={{ margin: 0, fontWeight: 700 }}>{target}</dd>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <dt>{t("支払い間隔")}</dt>
                    <dd style={{ margin: 0 }}>{intervalLabel(change.interval)}</dd>
                  </div>
                </>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <dt>{t("お支払い額")}</dt>
                <dd style={{ margin: 0, fontWeight: 700 }}>
                  {change.amountDueMinor > 0 ? usd(change.amountDueMinor) : t("お支払いはありません")}
                </dd>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <dt>{t("適用日")}</dt>
                <dd style={{ margin: 0 }}>{fmtDate(change.effectiveAt, ja)}</dd>
              </div>
            </dl>
            {/* Timing copy from the server's kind, never the tier direction: a year->month
                lane is scheduled even on a tier increase, so no downgrade wording here. */}
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%", padding: "10px 0", fontSize: 14, cursor: "pointer" }}
              onClick={confirm}
            >
              {samePlan
                ? change.kind === "upgrade"
                  ? t(change.interval === "year" ? "年払いに変更" : "月払いに変更")
                  : t("次の更新で変更")
                : change.kind === "upgrade"
                  ? change.currentPlan === change.targetPlan
                    ? t("今すぐ変更")
                    : t("今すぐアップグレード")
                  : t("次の更新で変更")}
            </button>
            <button
              type="button"
              className="btn"
              style={{ width: "100%", marginTop: 8, padding: "8px 0", fontSize: 13, cursor: "pointer" }}
              onClick={close}
            >
              {t("戻る")}
            </button>
          </>
        )}

        {phase === "working" && <p style={{ fontSize: 13 }}>{t("変更を受け付けました。確定を確認しています…")}</p>}

        {phase === "pending" && (
          <>
            <p style={{ fontSize: 13, lineHeight: 1.6 }}>{t("変更は保留中です。確定までお待ちください。")}</p>
            <button
              type="button"
              className="btn"
              style={{ width: "100%", padding: "8px 0", fontSize: 13, cursor: "pointer" }}
              onClick={checkStatus}
            >
              {t("状態を確認")}
            </button>
          </>
        )}

        {phase === "scheduled" && change && (
          // Server effective date only when valid; never invent one (billing controls).
          // Cross-tier scheduled gets the same UTC server-date parity as interval switches.
          <p style={{ fontSize: 13, lineHeight: 1.6 }}>
            {(() => {
              const d =
                Number.isSafeInteger(change.effectiveAt) && change.effectiveAt > 0
                  ? fmtDate(change.effectiveAt, ja)
                  : null;
              return samePlan
                ? d
                  ? t(
                      change.interval === "year"
                        ? "年払いへの変更予定（{{date}}から）"
                        : "月払いへの変更予定（{{date}}から）",
                      { date: d },
                    )
                  : t(change.interval === "year" ? "年払いへの変更予定" : "月払いへの変更予定")
                : d
                  ? t("次の更新で {{plan}} に変更されます（{{date}}から）", { plan: target, date: d })
                  : t("次の更新で {{plan}} に変更されます。", { plan: target });
            })()}
          </p>
        )}

        {phase === "finalized" && (
          <p style={{ fontSize: 13, lineHeight: 1.6 }}>
            {samePlan ? t("支払い間隔を変更しました。") : t("プランを変更しました。")}
          </p>
        )}

        {phase === "expired" && (
          <>
            <p style={{ fontSize: 13, lineHeight: 1.6 }}>{t("この変更は期限切れです。もう一度やり直してください。")}</p>
            <button
              type="button"
              className="btn"
              style={{ width: "100%", marginTop: 8, padding: "8px 0", fontSize: 13, cursor: "pointer" }}
              onClick={requote}
            >
              {t("もう一度確認する")}
            </button>
          </>
        )}

        {phase === "error" && (
          <>
            <p style={{ fontSize: 13, lineHeight: 1.6, color: "#c00" }}>{error}</p>
            {change && (change.status === "provider_pending" || change.status === "held") ? (
              <button
                type="button"
                className="btn"
                style={{ width: "100%", padding: "8px 0", fontSize: 13, cursor: "pointer" }}
                onClick={checkStatus}
              >
                {t("状態を確認")}
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                style={{ width: "100%", padding: "8px 0", fontSize: 13, cursor: "pointer" }}
                onClick={requote}
              >
                {t("もう一度確認する")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
