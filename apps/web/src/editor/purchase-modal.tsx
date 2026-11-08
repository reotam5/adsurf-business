import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { billing, fmtYen, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";
import { EmbeddedCheckoutModal, PLAN_LABELS, PACK_LABELS, RECOMMENDED_PLAN } from "../pages/billing";

// BUY: the server saved-PM gate (code payment_method_required) used to dead-end at a toast
// pointing to the account page. The Run action opens this chooser instead: the user picks a
// plan or a credit pack and pays explicitly through embedded checkout. No autocharge, no
// silent purchase. A completed purchase attaches the card to the customer, which satisfies
// the gate on the next run attempt. Inline styles only - independent of shared stylesheets.
export function PurchaseModal({ workflowId, onClose }: { workflowId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [busy, setBusy] = useState("");
  const [embedded, setEmbedded] = useState<{ clientSecret: string; publishableKey: string } | null>(null);
  // Stable identity: the checkout modal effect depends on onClose; an inline arrow would
  // re-run initEmbeddedCheckout on every render and thrash the Stripe mount.
  const closeEmbedded = useCallback(() => setEmbedded(null), []);

  useEffect(() => {
    billing.catalog().then(setCatalog).catch((e) => setCatalogErr(e.message ?? t("価格情報を取得できません")));
    billing.balance().then(setBalance).catch(() => setBalance(null));
  }, [t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
      if (r.checkout?.url) { window.location.href = r.checkout.url; return; }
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
      const r = await billing.checkout(itemKey, `/studio/${workflowId}`);
      if (r.checkout?.clientSecret && r.checkout.publishableKey) {
        setEmbedded({ clientSecret: r.checkout.clientSecret, publishableKey: r.checkout.publishableKey });
        return;
      }
      if (r.checkout?.url) { window.location.href = r.checkout.url; return; }
      toast(t("決済の準備がまだできていません。"), true);
    } catch (e: any) {
      toast(e.message ?? t("購入手続きを開始できませんでした"), true);
    } finally {
      setBusy("");
    }
  };

  // Availability is server-declared only (fail-closed for money): purchases render active
  // ONLY when the catalog payload explicitly says purchasesEnabled === true.
  const purchasesEnabled = catalog?.purchasesEnabled === true;
  const purchaseNote = typeof catalog?.purchaseNote === "string" && catalog.purchaseNote.trim() ? catalog.purchaseNote : null;
  const currentPlanKey = balance?.plan?.planKey ?? null;
  // Server fail-closed notes stay the source of truth; known reasons are localized in
  // presentation, unknown reasons surface verbatim.
  const localizeNote = (note: string) =>
    note === "月額プランのクレジット条件が未確定のため、プラン購入はまだ有効化されていません。" || note === "決済機能はまだ有効化されていません。" ? t(note) : note;

  return (
    <div role="dialog" aria-modal="true" aria-label={t("生成にはクレジットカードの登録が必要です")}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: 8, overflowY: "auto" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 560, maxHeight: "calc(100dvh - 16px)", overflowY: "auto", WebkitOverflowScrolling: "touch", margin: "auto", background: "#fff", border: "2px solid #000", padding: 16, color: "#000" }}>
        <button type="button" onClick={onClose} aria-label={t("閉じる")}
          style={{ position: "absolute", top: 6, right: 8, border: "2px solid #000", background: "#fff", width: 30, height: 30, fontSize: 18, lineHeight: 1, cursor: "pointer", color: "#000" }}>
          ×
        </button>
        <h2 style={{ margin: "0 36px 8px 0", fontSize: 18 }}>{t("生成にはクレジットカードの登録が必要です")}</h2>
        <p style={{ margin: "0 0 12px", fontSize: 13, lineHeight: 1.6 }}>{t("プランまたはクレジットパックを購入すると、カードが保存されて生成を実行できるようになります。")}</p>
        {catalogErr && <p style={{ color: "#c00", fontSize: 13 }}>{t("価格情報を取得できません:")} {catalogErr}</p>}
        {catalog && !purchasesEnabled && (
          <p style={{ fontSize: 13, lineHeight: 1.6 }}>{purchaseNote ? localizeNote(purchaseNote) : t("現在、購入・加入の手続きは利用できません。サーバー側で有効化されている場合のみ購入できます。")}</p>
        )}
        {!catalog && !catalogErr ? (
          <div style={{ fontSize: 13 }}>{t("価格情報を読み込んでいます…")}</div>
        ) : catalog && (
          <>
            <h3 style={{ margin: "12px 0 4px", fontSize: 14 }}>{t("月額プラン")}</h3>
            <p style={{ margin: "0 0 8px", fontSize: 12, opacity: 0.75 }}>{t("継続的に制作する方におすすめ。クレジット単価がお得になります。")}</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {catalog.plans.map((p) => {
                const available = purchasesEnabled && p.available !== false;
                const current = currentPlanKey === p.key;
                const recommended = p.key === RECOMMENDED_PLAN;
                return (
                  <div key={p.key} style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid #000", padding: "6px 8px", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 700 }}>{PLAN_LABELS[p.key] ?? t(p.nameJa)}</span>
                    <span>{fmtYen(p.priceJpy)}<span style={{ fontSize: 12 }}>{t(" / 月")}</span></span>
                    <span style={{ fontSize: 12, opacity: 0.75 }}>{t("{{approx}}{{credits}} クレジット / 月", { approx: p.creditsApproximate ? t("約") : "", credits: p.creditsPerMonth.toLocaleString("ja-JP") })}</span>
                    <button type="button" disabled={!!busy || current || !available} onClick={() => buy(p.key)}
                      style={{ marginLeft: "auto", border: "2px solid #000", background: recommended && available && !current ? "#000" : "#fff", color: recommended && available && !current ? "#fff" : "#000", padding: "4px 10px", fontSize: 12, cursor: available && !current ? "pointer" : "default" }}>
                      {busy === p.key ? t("処理中…") : current ? t("加入中") : available ? (recommended ? t("このプランを選択") : t("プランを選択")) : t("準備中")}
                    </button>
                  </div>
                );
              })}
            </div>
            <h3 style={{ margin: "12px 0 4px", fontSize: 14 }}>{t("クレジットを追加")}</h3>
            <p style={{ margin: "0 0 8px", fontSize: 12, opacity: 0.75 }}>{t("月額契約なし。必要なときだけ購入できます。")}</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {catalog.packs.map((p) => {
                const available = purchasesEnabled && p.available !== false;
                return (
                  <div key={p.key} style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid #000", padding: "6px 8px", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 700 }}>{PACK_LABELS[p.key] ?? t(p.nameJa)}</span>
                    <span>{fmtYen(p.priceJpy)}</span>
                    <span style={{ fontSize: 12, opacity: 0.75 }}>{t("{{n}} クレジット", { n: p.credits.toLocaleString("ja-JP") })}<span style={{ marginLeft: 4 }}>{t("買い切り")}</span></span>
                    <button type="button" disabled={!!busy || !available} onClick={() => buy(p.key)}
                      style={{ marginLeft: "auto", border: "2px solid #000", background: available ? "#000" : "#fff", color: available ? "#fff" : "#000", padding: "4px 10px", fontSize: 12, cursor: available ? "pointer" : "default" }}>
                      {busy === p.key ? t("処理中…") : available ? t("クレジットを購入") : t("購入できません")}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div style={{ marginTop: 12, borderTop: "1px solid #000", paddingTop: 10 }}>
          <p style={{ margin: "0 0 6px", fontSize: 12, lineHeight: 1.6, opacity: 0.85 }}>{t("すでに購入済みの場合、カードのみの登録は無料です。この登録で料金は発生しません。カードは保存され、次回以降の購入に利用できます。")}</p>
          <button type="button" disabled={!!busy} onClick={registerCard}
            style={{ border: "2px solid #000", background: "#fff", color: "#000", padding: "6px 12px", fontSize: 13, cursor: busy ? "default" : "pointer" }}>
            {busy === "card" ? t("処理中…") : t("カードだけ登録する（無料）")}
          </button>
        </div>
      </div>
      {embedded && (
        <EmbeddedCheckoutModal
          clientSecret={embedded.clientSecret}
          publishableKey={embedded.publishableKey}
          onClose={closeEmbedded}
        />
      )}
    </div>
  );
}
