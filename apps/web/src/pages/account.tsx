import { useEffect, useState } from "react";
import { billing, type CreatorEarnings } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { dateLocale } from "../i18n";

function formatCash(tenths: number | undefined): string {
  if(tenths===undefined||!Number.isSafeInteger(tenths)||tenths<0)return "確認できません";
  const exact=BigInt(tenths),whole=exact/10n,fraction=exact%10n;
  return "¥"+whole.toLocaleString("ja-JP")+(fraction?"."+fraction.toString():"");
}

function releaseDate(value: string): string {
  const normalized=value.replace(" ","T").replace(/([+-]\d{2})$/,"$1:00");
  const date=new Date(normalized);
  return Number.isFinite(date.getTime())?date.toLocaleString(dateLocale()):"確認できません";
}

export function AccountPage() {
  const { t } = useTranslation();
  const session = authClient.useSession();
  const user = session.data?.user;
  const [earnings, setEarnings] = useState<CreatorEarnings["creator"] | null>(null);
  const [earningsErr, setEarningsErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    billing.creatorEarnings()
      .then((r) => setEarnings(r.creator))
      .catch((e) => setEarningsErr(e.message ?? t("取得できません")));
  }, []);

  const startConnect = async () => {
    setBusy(true);
    try {
      const { connect } = await billing.creatorConnectLink();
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

  return (
    <>
      <h1 className="page-title">{t("アカウント")}</h1>
      <p className="page-sub">{user?.name ?? ""}（{user?.email ?? ""}）</p>

      <h2 className="section-title">{t("作者へのお支払い")}</h2>
      <div className="card" style={{ padding: 20, maxWidth: 560, display: "flex", flexDirection: "column", gap: 10 }}>
        {earningsErr ? (
          <p className="muted" style={{ margin: 0 }}>{t("作者向けの支払い情報を表示できません:")} {earningsErr}</p>
        ) : !earnings ? (
          <p className="muted" style={{ margin: 0 }}>{t("読み込み中…")}</p>
        ) : (
          <>
            {earnings.cashTenthsJpy == null ? <p className="muted">{t("現金売上の残高を確認できません。")}</p> : <>
              <div style={{display:"flex",gap:28,flexWrap:"wrap"}}>
                <div><div className="muted" style={{fontSize:11}}>{t("現金売上（返金分を除く）")}</div><b style={{fontSize:20}}>{formatCash(earnings.cashTenthsJpy)}</b></div>
                <div><div className="muted" style={{fontSize:11}}>{t("2週間の保留中")}</div><b style={{fontSize:20}}>{formatCash(earnings.cashHeldTenthsJpy)}</b></div>
                <div><div className="muted" style={{fontSize:11}}>{t("保留期間を過ぎた売上")}</div><b style={{fontSize:20}}>{formatCash(earnings.cashWithdrawableTenthsJpy)}</b></div>
              </div>
              {earnings.cashNextReleaseAt&&<p className="muted" style={{margin:0,fontSize:12}}>{t("次の保留解除:")} {t(releaseDate(earnings.cashNextReleaseAt))}</p>}
            </>}
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              {t("ワークフロー販売代金の80%が作者の現金売上です。返金された売上は残高から除かれます。生成用クレジットとは別に管理されます。")}{" "}
              {t("現在、この環境では出金は利用できません。")}
            </p>
            {earnings.balanceTenthsJpy>0&&<p className="muted" style={{margin:0,fontSize:12}}>{t("旧クレジット販売分の作者残高: {{amount}}（現金売上とは別）", { amount: t(formatCash(earnings.balanceTenthsJpy)) })}</p>}
            {!earnings.connectDetailsSubmitted && (
              <button className="btn btn-primary btn-sm" style={{ alignSelf: "flex-start" }} onClick={startConnect} disabled={busy}>
                {busy ? t("処理中…") : t("受取口座を登録（Stripe Connect）")}
              </button>
            )}
          </>
        )}
      </div>

      <h2 className="section-title">{t("法務")}</h2>
      <div style={{ display: "flex", gap: 14, fontSize: 13 }}>
        <a href="/legal/terms">{t("利用規約")}</a>
        <a href="/legal/tokusho">{t("特定商取引法に基づく表記")}</a>
        <a href="/legal/privacy">{t("プライバシーポリシー")}</a>
      </div>
    </>
  );
}
