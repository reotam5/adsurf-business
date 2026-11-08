import { useCallback, useEffect, useRef, useState } from "react";
import { loadStripe } from "@stripe/stripe-js";
import { billing, fmtYen, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

const gb = (bytes: number) => Math.round(bytes / 2 ** 30); // server quotas are GiB-based; display same unit so 10 GiB never renders as 11 GB

// Display tier names by catalog key (server nameJa stays the admin-facing label).
const PLAN_LABELS: Record<string, string> = { plan_intro: "STARTER", plan_mid: "PRO", plan_pro: "BUSINESS" };
const PACK_LABELS: Record<string, string> = { pack_small: "SMALL", pack_medium: "MEDIUM", pack_large: "LARGE" };
const RECOMMENDED_PLAN = "plan_mid";

// EMB: Stripe embedded checkout (inline styles only - keeps this component independent of
// shared stylesheets owned by other work lanes). Completing payment redirects to
// /billing?checkout=success via the session return_url; closing abandons the session
// (the next purchase reuses the same open session server-side).
function EmbeddedCheckoutModal({ clientSecret, publishableKey, onClose }: { clientSecret: string; publishableKey: string; onClose: () => void }) {
  const { t } = useTranslation();
  const mountRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    let checkout: { destroy: () => void } | null = null;
    (async () => {
      const stripe = await loadStripe(publishableKey);
      if (!stripe || cancelled) return;
      const ec = await stripe.initEmbeddedCheckout({ clientSecret });
      if (cancelled) { ec.destroy(); return; }
      checkout = ec;
      if (mountRef.current) ec.mount(mountRef.current);
    })();
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { cancelled = true; window.removeEventListener("keydown", onKey); checkout?.destroy(); };
  }, [clientSecret, publishableKey, onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={t("お支払い")}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: 8, overflowY: "auto" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 480, maxHeight: "calc(100dvh - 16px)", overflowY: "auto", WebkitOverflowScrolling: "touch", margin: "auto", background: "#fff", border: "2px solid #000", borderRadius: 0, padding: 4 }}>
        <button type="button" ref={closeRef} onClick={onClose} aria-label={t("決済を閉じる")}
          style={{ position: "absolute", top: 6, right: 8, zIndex: 2, border: "2px solid #000", background: "#fff", width: 30, height: 30, fontSize: 18, lineHeight: 1, cursor: "pointer", color: "#000" }}>
          ×
        </button>
        <div ref={mountRef} />
      </div>
    </div>
  );
}

export function BillingPage() {
  const { t } = useTranslation();
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [busy, setBusy] = useState("");
  const [embedded, setEmbedded] = useState<{ clientSecret: string; publishableKey: string } | null>(null);
  // Stable identity: the modal effect depends on onClose; an inline arrow would re-run
  // initEmbeddedCheckout on every parent render and thrash the Stripe mount.
  const closeEmbedded = useCallback(() => setEmbedded(null), []);

  useEffect(() => {
    billing.balance().then(setBalance).catch(() => setBalance(null));
    billing.catalog().then(setCatalog).catch((e) => setCatalogErr(e.message ?? t("価格情報を取得できません")));
  }, []);

  // EMB: return from an embedded checkout completion (?checkout=success). The credit
  // grant arrives via webhook, which can lag the redirect by a moment, so the balance
  // is refetched a few times before settling.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    window.history.replaceState({}, "", "/billing");
    toast(t("購入ありがとうございます。クレジットを反映しています…"));
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      billing.balance().then(setBalance).catch(() => {});
      if (n >= 5) clearInterval(timer);
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  const buy = async (itemKey: string) => {
    setBusy(itemKey);
    try {
      const r = await billing.checkout(itemKey);
      if (r.checkout?.clientSecret && r.checkout.publishableKey) {
        setEmbedded({ clientSecret: r.checkout.clientSecret, publishableKey: r.checkout.publishableKey });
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

  const credits = balance?.balance?.balance ?? null;
  const currentPlanKey = balance?.plan?.planKey ?? null;
  // Availability is server-declared only: purchases render active ONLY when the catalog
  // payload explicitly says purchasesEnabled === true. Absent means not declared, which
  // renders as unavailable (fail-closed for money). No client-side assumption.
  const purchasesEnabled = catalog?.purchasesEnabled === true;
  const purchaseNote = typeof catalog?.purchaseNote === "string" && catalog.purchaseNote.trim() ? catalog.purchaseNote : null;

  const planNote = catalog?.plans.find((p) => p.available === false && typeof p.purchaseNote === "string" && p.purchaseNote.trim())?.purchaseNote ?? null;
  // Server fail-closed notes stay the source of truth; known reasons are localized in
  // presentation, unknown reasons surface verbatim.
  const localizeNote = (note: string) =>
    note === "月額プランのクレジット条件が未確定のため、プラン購入はまだ有効化されていません。" || note === "決済機能はまだ有効化されていません。" ? t(note) : note;

  const faq: { q: string; a: string }[] = [
    { q: t("クレジットの仕組みと生成コストはどう決まりますか？"), a: t("1クレジット = 7円です。生成に必要なクレジットはモデルと設定によって変わるため、実行前に必ず見積もりが表示されます。課金は実際の使用量に基づいて確定し、失敗がサーバーで確定した生成は返却対象です。最終的な課金・返却は履歴と残高で確認できます。") },
    { q: t("クレジットに有効期限はありますか？"), a: t("購入したクレジットに有効期限は設定されていません。なお、無料・クレジットのみの利用では、生成・アップロードした素材と、他の作者のワークフローから取り込んだ素材の利用期限は取得から30日です。") },
    { q: t("未使用のクレジットは翌月に繰り越せますか？"), a: t("月額プランのクレジットは繰り越されず、毎月の更新で付与数にリセットされます。買い切りで購入したクレジットはリセットされず、そのまま残ります。") },
    { q: t("月額プランはいつ更新されますか？"), a: t("毎月の請求日に更新され、その時点で月額クレジットが付与数にリセットされます。") },
    { q: t("月額プランはいつでも解約できますか？"), a: t("はい。解約すると次の更新日以降の請求が止まり、現在の請求期間の終わりまでプランを利用できます。") },
    { q: t("解約すると保存した素材はどうなりますか？"), a: t("月額プラン加入中はプランの保存容量の範囲で保存されます。プラン終了後は無料・クレジットのみの利用と同じ扱いになり、素材の利用期限は取得から30日です。期限を過ぎた素材は新しい入力やコピーには利用できませんが、自動削除は現在停止しており、期限が来ただけで素材のデータが削除されることはありません。ワークフロー自体に利用期限はありません。") },
    { q: t("クレジットが不足した場合はどうなりますか？"), a: t("実行前の見積もりで必要なクレジットを確認できます。残高が不足している場合は新しい生成を開始できないため、クレジットを追加してからお試しください。") },
  ];

  return (
    <div className="billing">
      <h1 className="page-title">{t("料金・クレジット")}</h1>
      <p className="billing-sub">{t("制作スタイルに合わせて、お好きなプランをお選びください。")}</p>

      <div className="billing-balance">
        <span className="bal-label">{t("現在の残高")}</span>
        <span className="bal-num">{credits === null ? "—" : credits.toLocaleString("ja-JP")}</span>
        <span className="bal-unit">{t("クレジット")}</span>
      </div>

      {catalogErr && <p className="field-error">{t("価格情報を取得できません:")} {catalogErr}</p>}

      {catalog && !purchasesEnabled && (
        <p className="billing-note">
          {purchaseNote ? localizeNote(purchaseNote) : t("現在、購入・加入の手続きは利用できません。サーバー側で有効化されている場合のみ購入できます。")}
        </p>
      )}

      <section className="billing-section">
        <h2 className="section-title">{t("月額プラン")}</h2>
        <p className="billing-section-desc">{t("継続的に制作する方におすすめ。クレジット単価がお得になります。")}</p>
        {catalog && planNote && purchasesEnabled && <p className="billing-note">{localizeNote(planNote)}</p>}
        {!catalog ? (
          <div className="empty-note">{t("価格情報を読み込んでいます…")}</div>
        ) : (
          <div className="plan-grid">
            {catalog.plans.map((p) => {
              const available = purchasesEnabled && p.available !== false;
              const current = currentPlanKey === p.key;
              const recommended = p.key === RECOMMENDED_PLAN;
              return (
                <div key={p.key} className={`card plan-card ${recommended ? "recommended" : ""} ${current ? "current" : ""}`}>
                  {recommended && <span className="plan-badge">{t("おすすめ")}</span>}
                  {current && <span className="plan-current">{t("加入中")}</span>}
                  <span className="plan-name">{PLAN_LABELS[p.key] ?? t(p.nameJa)}</span>
                  <span className="plan-price">
                    {fmtYen(p.priceJpy)}
                    <span className="per">{t(" / 月")}</span>
                  </span>
                  <span className="plan-credits">
                    {t("{{approx}}{{credits}} クレジット / 月", { approx: p.creditsApproximate ? t("約") : "", credits: p.creditsPerMonth.toLocaleString("ja-JP") })}
                  </span>
                  <span className="plan-divider" />
                  <span className="plan-spec">{t("ストレージ {{gb}} GB", { gb: gb(p.storageQuotaBytes) })}</span>
                  <span className="plan-spec">{t("1クレジットあたり 約 {{price}}", { price: `¥${(p.priceJpy / p.creditsPerMonth).toFixed(2)}` })}</span>
                  <button
                    className={`btn ${recommended && available ? "btn-primary" : ""} plan-cta`}
                    disabled={!!busy || current || !available}
                    onClick={() => buy(p.key)}
                  >
                    {busy === p.key ? t("処理中…") : current ? t("加入中") : available ? (recommended ? t("このプランを選択") : t("プランを選択")) : t("準備中")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="billing-section">
        <h2 className="section-title">{t("クレジットを追加")}</h2>
        <p className="billing-section-desc">{t("月額契約なし。必要なときだけ購入できます。")}</p>
        {!catalog ? (
          <div className="empty-note">{t("価格情報を読み込んでいます…")}</div>
        ) : (
          <div className="pack-grid">
            {catalog.packs.map((p) => {
              const available = purchasesEnabled && p.available !== false;
              return (
                <div key={p.key} className="card pack-card">
                  <span className="pack-name">{PACK_LABELS[p.key] ?? t(p.nameJa)}</span>
                  <span className="pack-price">{fmtYen(p.priceJpy)}</span>
                  <span className="pack-credits">{t("{{n}} クレジット", { n: p.credits.toLocaleString("ja-JP") })}</span>
                  <span className="pack-kind">{t("買い切り")}</span>
                  <button className="btn btn-primary btn-sm pack-cta" disabled={!!busy || !available} onClick={() => buy(p.key)}>
                    {busy === p.key ? t("処理中…") : available ? t("クレジットを購入") : t("購入できません")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {embedded && (
        <EmbeddedCheckoutModal
          clientSecret={embedded.clientSecret}
          publishableKey={embedded.publishableKey}
          onClose={closeEmbedded}
        />
      )}

      <section className="billing-section">
        <h2 className="section-title">{t("よくある質問")}</h2>
        <div className="faq">
          {faq.map((f, i) => (
            <details key={i}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
