import { useEffect, useState } from "react";
import { billing, fmtYen, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

const gb = (bytes: number) => Math.round(bytes / 2 ** 30); // server quotas are GiB-based; display same unit so 10 GiB never renders as 11 GB

export function BillingPage() {
  const { t } = useTranslation();
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    billing.balance().then(setBalance).catch(() => setBalance(null));
    billing.catalog().then(setCatalog).catch((e) => setCatalogErr(e.message ?? t("価格情報を取得できません")));
  }, []);

  const buy = async (itemKey: string) => {
    setBusy(itemKey);
    try {
      const r = await billing.checkout(itemKey);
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

  return (
    <>
      <h1 className="page-title">{t("クレジット・プラン")}</h1>
      <p className="page-sub">{t("1クレジット = 7円。課金は実際の使用量に基づき確定します。失敗がサーバーで確定した生成は返却対象です。最終的な課金・返却は履歴と残高で確認してください。")}</p>

      <div className="card balance-hero">
        <span className="balance-num">{credits === null ? "—" : credits.toLocaleString("ja-JP")}</span>
        <span className="muted">{t("クレジット残高")}{credits !== null && t(" （{{yen}}相当）", { yen: fmtYen(credits * 7) })}</span>
      </div>

      {catalogErr && <p className="field-error">{t("価格情報を取得できません:")} {catalogErr}</p>}

      {catalog && !purchasesEnabled && (
        <p className="muted" style={{ fontSize: 13, maxWidth: 640 }}>
          {purchaseNote ?? t("現在、購入・加入の手続きは利用できません。サーバー側で有効化されている場合のみ購入できます。")}
        </p>
      )}

      <h2 className="section-title">{t("クレジットパック")}</h2>
      {!catalog ? (
        <div className="empty-note">{t("価格情報を読み込んでいます…")}</div>
      ) : (
        <div className="pack-grid">
          {catalog.packs.map((p) => (
            <div key={p.key} className="card pack-card">
              <span className="pack-price">{fmtYen(p.priceJpy)}</span>
              <b>{t(p.nameJa)}</b>
              <span className="muted" style={{ fontSize: 12 }}>{t("{{n}} クレジット", { n: p.credits.toLocaleString("ja-JP") })}</span>
              <button className="btn btn-primary btn-sm" disabled={!!busy || !purchasesEnabled || p.available === false} onClick={() => buy(p.key)}>
                {busy === p.key ? t("処理中…") : purchasesEnabled ? t("購入する") : t("購入できません")}
              </button>
            </div>
          ))}
        </div>
      )}

      <h2 className="section-title">{t("月額プラン（クレジットが割安）")}</h2>
      {!catalog ? (
        <div className="empty-note">{t("価格情報を読み込んでいます…")}</div>
      ) : (
        <div className="plan-grid">
          {catalog.plans.map((p) => (
            <div key={p.key} className={`card plan-card ${currentPlanKey === p.key ? "current" : ""}`}>
              {currentPlanKey === p.key && <span className="badge badge-public" style={{ position: "absolute", top: 12, right: 12 }}>{t("加入中")}</span>}
              <b>{t(p.nameJa)}</b>
              <span className="pack-price">{fmtYen(p.priceJpy)}<span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>{t("/月")}</span></span>
              <span className="muted" style={{ fontSize: 12 }}>
                {t("毎月 {{approx}}{{credits}}クレジット・保存容量{{gb}}GB", { approx: p.creditsApproximate ? t("約") : "", credits: p.creditsPerMonth.toLocaleString("ja-JP"), gb: gb(p.storageQuotaBytes) })}
              </span>
              <button className="btn btn-sm btn-primary" disabled={!!busy || currentPlanKey === p.key || !purchasesEnabled || p.available === false} onClick={() => buy(p.key)}>
                {busy === p.key ? t("処理中…") : currentPlanKey === p.key ? t("加入中") : purchasesEnabled ? t("加入する") : t("加入できません")}
              </button>
            </div>
          ))}
        </div>
      )}

      <h2 className="section-title">{t("素材の保存と利用期限")}</h2>
      <p className="muted" style={{ fontSize: 13, maxWidth: 640 }}>
        {t("無料・クレジットのみの利用では、新しく生成・アップロードした素材と、他の作者のワークフローから取り込んだ素材の利用期限は取得から30日です。")}{" "}
        {t("月額プラン加入中はプランの保存容量の範囲で保存されます。ワークフロー自体には利用期限はありません。")}{" "}
        {t("期限を過ぎた素材は新しい入力やコピーには利用できません。自動削除は現在停止しており、期限が来ただけで素材のデータが削除されることはありません。")}
      </p>
    </>
  );
}
