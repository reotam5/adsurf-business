import { useEffect, useState } from "react";
import { billing, fmtYen, type CreatorEarnings } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";

export function AccountPage() {
  const session = authClient.useSession();
  const user = session.data?.user;
  const [earnings, setEarnings] = useState<CreatorEarnings["creator"] | null>(null);
  const [earningsErr, setEarningsErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    billing.creatorEarnings()
      .then((r) => setEarnings(r.creator))
      .catch((e) => setEarningsErr(e.message ?? "取得できません"));
  }, []);

  const startConnect = async () => {
    setBusy(true);
    try {
      const { connect } = await billing.creatorConnectLink();
      if (connect?.onboardingUrl) {
        window.location.href = connect.onboardingUrl;
        return;
      }
      toast("口座登録を開始できませんでした。", true);
    } catch (e: any) {
      toast(e.message ?? "Stripe Connectの開始に失敗しました", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1 className="page-title">アカウント</h1>
      <p className="page-sub">{user?.name ?? ""}（{user?.email ?? ""}）</p>

      <h2 className="section-title">作者へのお支払い</h2>
      <div className="card" style={{ padding: 20, maxWidth: 560, display: "flex", flexDirection: "column", gap: 10 }}>
        {earningsErr ? (
          <p className="muted" style={{ margin: 0 }}>作者向けの支払い情報を表示できません: {earningsErr}</p>
        ) : !earnings ? (
          <p className="muted" style={{ margin: 0 }}>読み込み中…</p>
        ) : (
          <>
            <div style={{ display: "flex", gap: 28 }}>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>受け取り可能</div>
                <b style={{ fontSize: 20 }}>{fmtYen(Math.floor(earnings.balanceTenthsJpy / 10))}</b>
              </div>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              販売代金の80%が現金で支払われます（1クレジット=7円の固定換算）。クレジット残高とは別に管理されます。
            </p>
            {!earnings.connectDetailsSubmitted && (
              <button className="btn btn-primary btn-sm" style={{ alignSelf: "flex-start" }} onClick={startConnect} disabled={busy}>
                {busy ? "処理中…" : "受取口座を登録（Stripe Connect）"}
              </button>
            )}
          </>
        )}
      </div>

      <h2 className="section-title">法務</h2>
      <div style={{ display: "flex", gap: 14, fontSize: 13 }}>
        <a href="/legal/terms">利用規約</a>
        <a href="/legal/tokusho">特定商取引法に基づく表記</a>
        <a href="/legal/privacy">プライバシーポリシー</a>
      </div>
    </>
  );
}
