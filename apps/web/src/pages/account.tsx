import { useEffect, useState } from "react";
import { billing, type CreatorEarnings } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { dateLocale } from "../i18n";
import { Mail, CreditCard, ChevronRight } from "lucide-react";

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
  const [portalBusy, setPortalBusy] = useState(false);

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

  const openPortal = async () => {
    setPortalBusy(true);
    try {
      const { url } = await billing.portal();
      if (url) {
        window.location.href = url;
        return;
      }
      toast(t("決済設定ページを開けませんでした。"), true);
    } catch (e: any) {
      toast(e.message ?? t("決済設定ページを開けませんでした。"), true);
    } finally {
      setPortalBusy(false);
    }
  };

  const initials = ((user?.name ?? "").trim() || (user?.email ?? "?")).slice(0, 1).toUpperCase();

  const payoutState = !earnings ? "loading"
    : !earnings.connectAccountExists ? "unregistered"
    : earnings.connectDetailsSubmitted ? "registered" : "incomplete";

  return (
    <div className="acct">
      <header className="acct-head">
        <h1 className="page-title">{t("アカウント")}</h1>
        <p className="page-sub">{t("アカウント情報とクリエイター収益を管理できます。")}</p>
        <div className="acct-identity">
          <span className="acct-avatar" aria-hidden="true">{initials}</span>
          <span className="acct-who">
            <span className="acct-name">{user?.name ?? ""}</span>
            <span className="acct-email">{user?.email ?? ""}</span>
          </span>
        </div>
      </header>

      <section className="acct-section">
        <h2 className="section-title">{t("クリエイター収益")}</h2>
        <p className="acct-section-desc">{t("ワークフロー販売による収益状況")}</p>
        <div className="card acct-earn">
          {earningsErr ? (
            <p className="acct-error">{t("作者向けの支払い情報を表示できません:")} {earningsErr}</p>
          ) : !earnings ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "34%", height: 12 }} />
              <span className="acct-skel" style={{ width: "52%", height: 30 }} />
              <span className="acct-skel" style={{ width: "44%", height: 12 }} />
            </div>
          ) : earnings.cashTenthsJpy == null ? (
            <p className="acct-error">{t("現金売上の残高を確認できません。")}</p>
          ) : (
            <>
              <div className="acct-metrics">
                <div className="acct-metric acct-metric-primary">
                  <div className="acct-metric-label">{t("累計収益（返金を除く）")}</div>
                  <div className="acct-metric-value">{t(formatCash(earnings.cashTenthsJpy))}</div>
                  <div className="acct-metric-desc">{t("返金分を除いた累計額")}</div>
                </div>
                <div className="acct-metric">
                  <div className="acct-metric-label">{t("保留中")}</div>
                  <div className="acct-metric-value">{t(formatCash(earnings.cashHeldTenthsJpy))}</div>
                  <div className="acct-metric-desc">{t("14日間の保留期間中")}</div>
                  {earnings.cashNextReleaseAt && (
                    <div className="acct-metric-note">{t("次の保留解除:")} {t(releaseDate(earnings.cashNextReleaseAt))}</div>
                  )}
                </div>
                <div className="acct-metric">
                  <div className="acct-metric-label">{t("出金可能額")}</div>
                  <div className="acct-metric-value">{t(formatCash(earnings.cashWithdrawableTenthsJpy))}</div>
                  <div className="acct-metric-desc">{t("保留期間終了後の受取可能額")}</div>
                </div>
              </div>
              {earnings.balanceTenthsJpy > 0 && (
                <p className="acct-earn-foot">{t("旧クレジット販売分の作者残高: {{amount}}（現金売上とは別）", { amount: t(formatCash(earnings.balanceTenthsJpy)) })}</p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="acct-section">
          <h2 className="section-title">{t("受取口座")}</h2>
          <div className="card acct-payout">
            {!earnings && !earningsErr ? (
              <div className="acct-skel-group" aria-label={t("読み込み中…")}>
                <span className="acct-skel" style={{ width: "30%", height: 12 }} />
                <span className="acct-skel" style={{ width: "70%", height: 12 }} />
                <span className="acct-skel" style={{ width: "46%", height: 12 }} />
              </div>
            ) : earningsErr ? (
              <p className="acct-error">{t("状態を確認できません")}</p>
            ) : (
              <>
                {payoutState === "registered" ? (
                  <span className="acct-chip ok">{t("登録済み")}</span>
                ) : payoutState === "incomplete" ? (
                  <span className="acct-chip">{t("追加情報が必要です")}</span>
                ) : (
                  <span className="acct-chip">{t("未登録")}</span>
                )}
                <p>
                  {payoutState === "registered"
                    ? t("受取口座が登録されています。")
                    : payoutState === "incomplete"
                      ? t("Stripeで必要な情報を登録してください。")
                      : t("Stripeで受取口座を登録して、ワークフロー販売による収益を受け取りましょう。")}
                </p>
                {payoutState !== "registered" && (
                  <button className="btn btn-primary" onClick={startConnect} disabled={busy}>
                    {busy ? t("処理中…") : payoutState === "incomplete" ? t("登録を完了する") : t("Stripeで受取口座を登録")}
                  </button>
                )}
                <p className="acct-payout-note">{t("現在、この環境では出金は利用できません。")}</p>
              </>
            )}
          </div>
      </section>

      <section className="acct-section">
        <h2 className="section-title">{t("アカウント設定")}</h2>
        <div className="card acct-settings">
          <div className="acct-setting">
            <Mail size={16} strokeWidth={1.8} />
            <span className="acct-setting-text">
              <span className="acct-setting-label">{t("メールアドレス")}</span>
              <span className="acct-setting-desc">{user?.email ?? ""}</span>
            </span>
          </div>
          <button type="button" className="acct-setting acct-setting-link" onClick={openPortal} disabled={portalBusy}>
            <CreditCard size={16} strokeWidth={1.8} />
            <span className="acct-setting-text">
              <span className="acct-setting-label">{t("お支払い方法")}</span>
              <span className="acct-setting-desc">{portalBusy ? t("処理中…") : t("登録済みのお支払い方法を管理")}</span>
            </span>
            <ChevronRight size={16} strokeWidth={1.8} className="acct-chevron" />
          </button>
        </div>
      </section>

      <footer className="acct-legal">
        <h2 className="acct-legal-title">{t("法的情報")}</h2>
        <nav>
          <a href="/legal/terms">{t("利用規約")}</a>
          <a href="/legal/privacy">{t("プライバシーポリシー")}</a>
          <a href="/legal/tokusho">{t("特定商取引法に基づく表記")}</a>
        </nav>
      </footer>
    </div>
  );
}
