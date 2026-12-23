import { PlanCard } from "../plan-card";
import { PackCard } from "../pack-card";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { billing, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";
import { EmbeddedCheckoutModal, RECOMMENDED_PLAN } from "../pages/billing";
import {
  onCreditsRefresh,
  refetchBalanceThroughSettle,
  creditsRefreshSignaledRecently,
  loadBalanceOnce,
} from "../credits-refresh";
import { useModalKeyboard } from "../modal-focus";

// BUY: generation-blocking billing states (server codes payment_method_required,
// balance_blocked, insufficient_credits) used to dead-end at a toast. The Run action opens
// this chooser instead: the user picks a plan or a credit pack and pays explicitly through
// embedded checkout. No autocharge, no silent purchase, and no automatic re-run after
// checkout - the user re-runs when ready. A completed purchase attaches the card to the
// customer, which satisfies the gate on the next run attempt.
// Inline styles only - independent of shared stylesheets.

// CRD: generation quote/run error codes that route here instead of an error toast. Shared
// so every generation start path (single run, run-from-here, asset re-run) behaves
// identically. Marketplace purchase codes are NOT routed here: buying a workflow keeps its
// own semantics.
export function purchaseRouteForCode(code: unknown): code is string {
  return code === "payment_method_required" || code === "balance_blocked" || code === "insufficient_credits";
}

export function PurchaseModal({
  workflowId,
  reason,
  onClose,
}: {
  workflowId: string;
  reason?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [interval, setInterval] = useState<"month" | "year">("year");
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [busy, setBusy] = useState("");
  const [embedded, setEmbedded] = useState<{
    clientSecret: string;
    publishableKey: string;
    packSessionId?: string | null;
    planSession?: { sessionId: string; itemKey: string } | null;
  } | null>(null);
  // Stable identity: the checkout modal effect depends on onClose; an inline arrow would
  // re-run initEmbeddedCheckout on every render and thrash the Stripe mount.
  const closeEmbedded = useCallback(() => setEmbedded(null), []);

  useEffect(() => {
    billing
      .catalog()
      .then(setCatalog)
      .catch((e) => setCatalogErr(e.message ?? t("価格情報を取得できません")));
    return loadBalanceOnce(setBalance);
  }, [t]);

  // CBR: keep the modal's own balance line honest through a purchase settle (including
  // a checkout that completed in another surface while this modal was open).
  useEffect(() => {
    let cancel: (() => void) | null = null;
    const refresh = () => {
      cancel?.();
      cancel = refetchBalanceThroughSettle((b) => setBalance(b));
    };
    const off = onCreditsRefresh(refresh);
    if (creditsRefreshSignaledRecently()) refresh();
    return () => {
      off();
      cancel?.();
    };
  }, []);

  // Full keyboard flow (keyboard access): initial focus, Tab containment, Escape, opener focus
  // return on unmount. Containment pauses while the embedded checkout iframe is open:
  // its key events live in the cross-origin frame, so trapping here would break the
  // payment form's own keyboard flow. Escape stays active exactly as before.
  const dialogRef = useRef<HTMLDivElement>(null);
  const embeddedRef = useRef(embedded);
  embeddedRef.current = embedded;
  useModalKeyboard(dialogRef, onClose, () => !embeddedRef.current);

  // PAY: a purchaser whose card was never saved (pre-fix pack checkout) can register a
  // card for free instead of paying again. Server enforces completed-purchase eligibility.
  const registerCard = async () => {
    setBusy("card");
    try {
      const r = await billing.cardSetup(`/studio/${workflowId}`);
      if (r.checkout?.clientSecret && r.checkout.publishableKey) {
        setEmbedded({ clientSecret: r.checkout.clientSecret, publishableKey: r.checkout.publishableKey });
        return;
      }

      if (r.checkout?.url) {
        window.location.href = r.checkout.url;
        return;
      }

      toast(t("カード登録の準備がまだできていません。"), true);
    } catch (e: any) {
      toast(e.message ?? t("カード登録を開始できませんでした"), true);
    } finally {
      setBusy("");
    }
  };

  const buy = async (itemKey: string) => {
    setBusy(itemKey);
    try {
      const isUsdPlan = catalog?.plans.some((p) => p.key === itemKey && p.currency === "usd");
      if (isUsdPlan) {
        window.location.href = `/billing?plan=${encodeURIComponent(itemKey)}&next=${encodeURIComponent(`/studio/${workflowId}`)}`;
        return;
      }

      const r = await billing.checkout(itemKey, `/studio/${workflowId}`);
      if (r.checkout?.clientSecret && r.checkout.publishableKey) {
        setEmbedded({
          clientSecret: r.checkout.clientSecret,
          publishableKey: r.checkout.publishableKey,
          packSessionId: catalog?.packs.some((p) => p.key === itemKey) ? r.checkout.id : null,
          planSession: catalog?.packs.some((p) => p.key === itemKey) ? null : { sessionId: r.checkout.id, itemKey },
        });
        return;
      }

      if (r.checkout?.url) {
        window.location.href = r.checkout.url;
        return;
      }

      toast(t("決済の準備がまだできていません。"), true);
    } catch (e: any) {
      toast(e.message ?? t("購入手続きを開始できませんでした"), true);
    } finally {
      setBusy("");
    }
  };

  // CRD: balance-blocked runs land here with the failing code as the reason. The chooser is
  // the same; only the framing copy and the now-irrelevant free card registration differ.
  const creditBlocked = reason === "balance_blocked" || reason === "insufficient_credits";
  const currentBalance =
    balance?.balance && typeof balance.balance.balance === "number" ? balance.balance.balance : null;
  // CRD: "balance is negative" is a claim about the LIVE balance. Once a (recovered) purchase
  // lifts it above zero, the stale reason must not keep saying so.
  const notNegative = reason === "balance_blocked" && currentBalance !== null && currentBalance >= 0;
  const recovered = notNegative && currentBalance! > 0;
  const heading = recovered
    ? t("クレジットを反映しました。")
    : notNegative
      ? t("クレジットが不足しています")
      : reason === "balance_blocked"
        ? t("クレジット残高がマイナスです")
        : reason === "insufficient_credits"
          ? t("クレジットが不足しています")
          : t("生成にはクレジットカードの登録が必要です");
  const intro = recovered
    ? t("残高が回復しました。閉じて、もう一度実行してください。")
    : notNegative
      ? t(
          "この生成に必要なクレジットが不足しています。プランまたはクレジットパックを購入してから、もう一度実行してください。",
        )
      : reason === "balance_blocked"
        ? t(
            "プランまたはクレジットパックを購入すると残高が回復し、生成を再開できます。購入後にもう一度実行してください。",
          )
        : reason === "insufficient_credits"
          ? t(
              "この生成に必要なクレジットが不足しています。プランまたはクレジットパックを購入してから、もう一度実行してください。",
            )
          : t("生成を実行するにはカードの登録が必要です。カード登録自体では料金は発生しません。");

  // Availability is server-declared only (fail-closed for money): purchases render active
  // ONLY when the catalog payload explicitly says purchasesEnabled === true.
  const purchasesEnabled = catalog?.purchasesEnabled === true;
  const purchaseNote =
    typeof catalog?.purchaseNote === "string" && catalog.purchaseNote.trim() ? catalog.purchaseNote : null;
  const currentPlanKey = balance?.plan?.planKey ?? null;
  // Server fail-closed notes stay the source of truth; known reasons are localized in
  // presentation, unknown reasons surface verbatim.
  const localizeNote = (note: string) =>
    note === "プラン購入は準備中です。" ||
    note === "購入手続きは準備中です。" ||
    note === "月額プランのクレジット条件が未確定のため、プラン購入はまだ有効化されていません。" ||
    note === "決済機能はまだ有効化されていません。"
      ? t(note)
      : note;

  return (
    <div
      ref={dialogRef}
      className="purchase-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={heading}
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
          maxWidth: 1180,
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
          onClick={onClose}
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
        <h2 style={{ margin: "0 36px 8px 0", fontSize: 18 }}>{heading}</h2>
        <p style={{ margin: "0 0 12px", fontSize: 13, lineHeight: 1.6 }}>{intro}</p>
        {creditBlocked && currentBalance !== null && (
          <p style={{ margin: "0 0 12px", fontSize: 13 }}>
            {t("現在の残高: {{balance}}クレジット", { balance: currentBalance.toLocaleString("ja-JP") })}
          </p>
        )}
        {catalogErr && (
          <p style={{ color: "#c00", fontSize: 13 }}>
            {t("価格情報を取得できません:")} {catalogErr}
          </p>
        )}
        {catalog && !purchasesEnabled && (
          <p style={{ fontSize: 13, lineHeight: 1.6 }}>
            {purchaseNote ? localizeNote(purchaseNote) : t("現在、購入手続きは準備中です。")}
          </p>
        )}
        {!catalog && !catalogErr ? (
          <div style={{ fontSize: 13 }}>{t("価格情報を読み込んでいます…")}</div>
        ) : (
          catalog && (
            <>
              <h3 style={{ margin: "12px 0 4px", fontSize: 14 }}>{t("プラン")}</h3>
              <p style={{ margin: "0 0 8px", fontSize: 12, opacity: 0.75 }}>
                {t("継続的に制作する方におすすめ。クレジット単価がお得になります。")}
              </p>
              {catalog.plans.some((p) => p.currency === "usd") && (
                <div className="val-billing-toggle" role="group" aria-label={t("請求間隔")}>
                  {(["month", "year"] as const).map((i) => (
                    <button key={i} className={interval === i ? "active" : ""} onClick={() => setInterval(i)}>
                      {t(i === "year" ? "年払い" : "月払い")}
                    </button>
                  ))}
                </div>
              )}
              <div className={`plan-grid${catalog.plans.some((p) => p.currency === "usd") ? " val-usd-grid" : ""}`}>
                {catalog.plans.map((p) => (
                  <PlanCard
                    key={p.key}
                    plan={p}
                    interval={interval}
                    current={currentPlanKey === p.key}
                    recommended={p.key === RECOMMENDED_PLAN}
                    available={purchasesEnabled && p.available !== false}
                    busy={!!busy}
                    processing={busy === p.key}
                    onSelect={() => buy(p.key)}
                  />
                ))}
              </div>
              <h3 style={{ margin: "12px 0 4px", fontSize: 14 }}>{t("クレジットを追加")}</h3>
              <a href="/billing#billing-faq" className="billing-note">
                {t("返金について")}
              </a>
              <p style={{ margin: "0 0 8px", fontSize: 12, opacity: 0.75 }}>{t("必要な分だけ、クレジットを追加。")}</p>

              <div className="pack-grid">
                {catalog.packs.map((p) => {
                  const available =
                    purchasesEnabled &&
                    p.available !== false &&
                    !!balance?.plan?.planKey &&
                    !!balance.plan.activeUntil &&
                    Date.parse(balance.plan.activeUntil) > Date.now();
                  return (
                    <PackCard
                      key={p.key}
                      pack={p}
                      baseline={catalog.packs.find((x) => x.key === "pack_small")}
                      available={available}
                      busy={!!busy}
                      processing={busy === p.key}
                      onSelect={() => buy(p.key)}
                    />
                  );
                })}
              </div>

              {catalog.packs.find((p) => p.purchaseNote)?.purchaseNote && (
                <p className="billing-note">{t(catalog.packs.find((p) => p.purchaseNote)!.purchaseNote!)}</p>
              )}
            </>
          )
        )}

        {!creditBlocked && (
          <div style={{ marginTop: 16, borderTop: "1px solid #111", paddingTop: 12 }}>
            <p>{t("有効なプランをご利用中、または購入済みの方はカードを無料で登録できます。")}</p>
            <button className="btn" disabled={!!busy} onClick={registerCard}>
              {busy === "card" ? t("処理中…") : t("カードだけ登録する（無料）")}
            </button>
          </div>
        )}
      </div>
      {embedded && (
        <EmbeddedCheckoutModal
          clientSecret={embedded.clientSecret}
          publishableKey={embedded.publishableKey}
          packSessionId={embedded.packSessionId}
          planSession={embedded.planSession}
          onClose={closeEmbedded}
        />
      )}
    </div>
  );
}
