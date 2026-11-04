import { useEffect, useState } from "react";
import { billing, fmtYen, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";

const gb = (bytes: number) => Math.round(bytes / 2 ** 30); // server quotas are GiB-based; display same unit so 10 GiB never renders as 11 GB

export function BillingPage() {
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    billing.balance().then(setBalance).catch(() => setBalance(null));
    billing.catalog().then(setCatalog).catch((e) => setCatalogErr(e.message ?? "価格情報を取得できません"));
  }, []);

  const buy = async (itemKey: string) => {
    setBusy(itemKey);
    try {
      const r = await billing.checkout(itemKey);
      if (r.checkout?.url) {
        window.location.href = r.checkout.url;
        return;
      }
      toast("決済の準備がまだできていません。", true);
    } catch (e: any) {
      toast(e.message ?? "購入手続きを開始できませんでした", true);
    } finally {
      setBusy("");
    }
  };

  const credits = balance?.balance?.balance ?? null;
  const currentPlanKey = balance?.plan?.planKey ?? null;

  return (
    <>
      <h1 className="page-title">クレジット・プラン</h1>
      <p className="page-sub">1クレジット = 7円。生成に失敗した場合はクレジットを全額お返しします。</p>

      <div className="card balance-hero">
        <span className="balance-num">{credits === null ? "—" : credits.toLocaleString("ja-JP")}</span>
        <span className="muted">クレジット残高{credits !== null && ` （${fmtYen(credits * 7)}相当）`}</span>
      </div>

      {catalogErr && <p className="field-error">価格情報を取得できません: {catalogErr}</p>}

      <h2 className="section-title">クレジットパック</h2>
      {!catalog ? (
        <div className="empty-note">価格情報を読み込んでいます…</div>
      ) : (
        <div className="pack-grid">
          {catalog.packs.map((p) => (
            <div key={p.key} className="card pack-card">
              <span className="pack-price">{fmtYen(p.priceJpy)}</span>
              <b>{p.nameJa}</b>
              <span className="muted" style={{ fontSize: 12 }}>{p.credits.toLocaleString("ja-JP")} クレジット</span>
              <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => buy(p.key)}>
                {busy === p.key ? "処理中…" : "購入する"}
              </button>
            </div>
          ))}
        </div>
      )}

      <h2 className="section-title">月額プラン（クレジットが割安）</h2>
      {!catalog ? (
        <div className="empty-note">価格情報を読み込んでいます…</div>
      ) : (
        <div className="plan-grid">
          {catalog.plans.map((p) => (
            <div key={p.key} className={`card plan-card ${currentPlanKey === p.key ? "current" : ""}`}>
              {currentPlanKey === p.key && <span className="badge badge-public" style={{ position: "absolute", top: 12, right: 12 }}>加入中</span>}
              <b>{p.nameJa}</b>
              <span className="pack-price">{fmtYen(p.priceJpy)}<span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>/月</span></span>
              <span className="muted" style={{ fontSize: 12 }}>
                毎月 {p.creditsApproximate ? "約" : ""}{p.creditsPerMonth.toLocaleString("ja-JP")}クレジット・保存容量{gb(p.storageQuotaBytes)}GB
              </span>
              <button className="btn btn-sm btn-primary" disabled={!!busy || currentPlanKey === p.key} onClick={() => buy(p.key)}>
                {busy === p.key ? "処理中…" : currentPlanKey === p.key ? "加入中" : "加入する"}
              </button>
            </div>
          ))}
        </div>
      )}

      <h2 className="section-title">保存ルール</h2>
      <p className="muted" style={{ fontSize: 13, maxWidth: 640 }}>
        無料・クレジットのみの利用では、生成した画像・動画・音声は30日後に自動削除されます。
        月額プラン加入中はプランの容量の範囲で保存されます。ワークフロー自体は期限なく保存されます。
      </p>
    </>
  );
}
