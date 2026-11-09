import { useCallback, useEffect, useRef, useState } from "react";
import { loadConnectAndInitialize } from "@stripe/connect-js";
import { billing, type CreatorEarnings, type CreatorImpact, type CreditHistoryEvent } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { Globe, Mail } from "lucide-react";
import { LanguageSelect } from "../language-select";
import { dateLocale } from "../i18n";

// CRH: credit usage history row label per ledger entry type (unknown types pass through).
function historyLabel(type: string, t: (s: string) => string): string {
  switch (type) {
    case "debit_generation": return t("生成の利用");
    case "refund_generation": return t("生成の返金");
    case "grant_plan_monthly": return t("月額プランのクレジット");
    case "purchase_pack": return t("クレジットパックの購入");
    case "grant_pack": return t("クレジットパックの付与");
    case "grant_signup_bonus": return t("登録ボーナス");
    case "debit_workflow_purchase": return t("ワークフローの購入");
    case "recovery_payment": return t("未払い分の回収");
    case "adjustment":
    case "adjustment_manual": return t("調整");
    default: return type;
  }
}
function historyLotLabel(lot: string, t: (s: string) => string): string {
  switch (lot) {
    case "plan": return t("プラン");
    case "signup_bonus": return t("ボーナス");
    case "pack": return t("パック");
    default: return lot;
  }
}

function formatCash(tenths: number | undefined): string {
  if(tenths===undefined||!Number.isSafeInteger(tenths)||tenths<0)return "確認できません";
  const exact=BigInt(tenths),whole=exact/10n,fraction=exact%10n;
  return "¥"+whole.toLocaleString("ja-JP")+(fraction?"."+fraction.toString():"");
}

// EMB: embedded Stripe Connect onboarding/management (inline styles only - independent of
// shared stylesheets). Falls back to the hosted AccountLink when no clientSecret comes back.
// Cache the instance/component across development effect replay. A mounted Stripe
// custom element must not be disconnected and reused: its channel is disposed on
// disconnect. Real DOM removal disposes the element and removes the cache entry.
const connectComponentCache = new Map<string, { instance: unknown; comp: any }>();

function EmbeddedConnectModal({ clientSecret, publishableKey, mode, onboardingUrl, onClose }: { clientSecret: string; publishableKey: string; mode: "onboarding" | "management"; onboardingUrl: string | null; onClose: () => void }) {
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
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [clientSecret]);
  useEffect(() => {
    const close = () => {
      connectComponentCache.delete(clientSecret);
      onCloseRef.current();
    };
    let entry = connectComponentCache.get(clientSecret);
    if (!entry) {
      // The initial session came from the user-initiated request. Every SDK refresh
      // must obtain a new AccountSession, never replay the already-claimed secret.
      let initialSessionAvailable = true;
      const instance = loadConnectAndInitialize({ publishableKey, fetchClientSecret: async () => {
        if (initialSessionAvailable) {
          initialSessionAvailable = false;
          return clientSecret;
        }
        const { connect } = await billing.creatorConnectLink();
        if (!connect?.clientSecret || connect.publishableKey !== publishableKey ||
          (connect.embeddedMode === "management" ? "management" : "onboarding") !== mode) {
          throw new Error("Stripe Connect session refresh failed");
        }
        return connect.clientSecret;
      } });
      const comp: any = (instance as any).create(mode === "management" ? "account-management" : "account-onboarding");
      if (mode !== "management" && comp?.setOnExit) comp.setOnExit(() => close());
      entry = { instance, comp };
      connectComponentCache.set(clientSecret, entry);
    }
    const comp = entry.comp;
    const mount = mountRef.current;
    // StrictMode replays effects without removing this DOM mount. Moving an already
    // connected Stripe custom element would disconnect its message channel.
    if (mount && comp.parentNode !== mount) mount.appendChild(comp as Node);
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // React's development effect replay is not a real unmount. Defer disposal
      // until DOM removal is observable; never detach and reattach a used element.
      queueMicrotask(() => {
        if (!mount?.isConnected) {
          try { comp?.remove?.(); } catch { /* detach best-effort */ }
          connectComponentCache.delete(clientSecret);
        }
      });
    };
  }, [clientSecret, publishableKey, mode]);
  return (
    <div role="dialog" aria-modal="true" aria-label={t("受取口座の設定")}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: 8, overflowY: "auto" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 720, minHeight: "min(400px, calc(100dvh - 16px))", maxHeight: "calc(100dvh - 16px)", overflowY: "auto", WebkitOverflowScrolling: "touch", margin: "auto", background: "#fff", border: "2px solid #000", borderRadius: 0, padding: 4 }}>
        <button type="button" ref={closeRef} onClick={onClose} aria-label={t("口座設定を閉じる")}
          style={{ position: "absolute", top: 6, right: 8, zIndex: 2, border: "2px solid #000", background: "#fff", width: 30, height: 30, fontSize: 18, lineHeight: 1, cursor: "pointer", color: "#000" }}>
          ×
        </button>
        <div ref={mountRef} />
        {stalled && (
          <div style={{ padding: "32px 20px", textAlign: "center" }}>
            <p style={{ margin: "0 0 16px" }}>{t("埋め込み画面を読み込めませんでした。Stripeの設定ページで続きを行えます。")}</p>
            {onboardingUrl && (
              <a href={onboardingUrl} style={{ display: "inline-block", border: "2px solid #000", background: "#000", color: "#fff", padding: "10px 20px", textDecoration: "none" }}>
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
  const [busy, setBusy] = useState(false);
  const [impact, setImpact] = useState<CreatorImpact["impact"] | null>(null);
  const [impactErr, setImpactErr] = useState("");
  const [history, setHistory] = useState<CreditHistoryEvent[] | null>(null);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyErr, setHistoryErr] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);

  const loadHistory = () => {
    setHistory(null);
    setHistoryErr("");
    setHistoryCursor(null);
    billing.history()
      .then((r) => { setHistory(r.events); setHistoryCursor(r.nextCursor); })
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
    new Date(iso).toLocaleString(dateLocale(), { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

  const loadEarnings = () => {
    setEarnings(null);
    setEarningsErr("");
    billing.creatorEarnings()
      .then((r) => setEarnings(r.creator))
      .catch((e) => setEarningsErr(e.message ?? t("取得できません")));
    billing.creatorImpact()
      .then((r) => setImpact(r.impact))
      .catch((e) => setImpactErr(e.message ?? t("取得できません")));
  };

  useEffect(loadEarnings, []);
  useEffect(loadHistory, []);

  const [connectEmbedded, setConnectEmbedded] = useState<{ clientSecret: string; publishableKey: string; mode: "onboarding" | "management"; onboardingUrl: string | null } | null>(null);
  // Stable identity: the modal effect depends on onClose; an inline arrow would re-mount
  // the Stripe component on every parent render.
  const closeConnectEmbedded = useCallback(() => setConnectEmbedded(null), []);

  const startConnect = async () => {
    setBusy(true);
    try {
      const { connect } = await billing.creatorConnectLink();
      if (connect?.clientSecret && connect.publishableKey) {
        setConnectEmbedded({ clientSecret: connect.clientSecret, publishableKey: connect.publishableKey, mode: connect.embeddedMode === "management" ? "management" : "onboarding", onboardingUrl: connect.onboardingUrl ?? null });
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
  const payoutState = !earnings ? "loading"
    : !earnings.connectAccountExists ? "unregistered"
    : !earnings.connectStatusLive ? "unknown"
    : (earnings.connectDetailsSubmitted && !earnings.connectRequirementsDue && !earnings.connectRestricted && earnings.connectPayoutsEnabled ? "registered" : "incomplete");

  return (
    <div className="acct">
      <header className="acct-head">
        <h1 className="page-title">{t("アカウント")}</h1>
        <p className="page-sub">{t("アカウント情報とクリエイター収益を管理できます。")}</p>
        <div className="acct-identity">
          <span className="acct-avatar" aria-hidden="true">{initials}</span>
          <span className="acct-who">
            <span className="acct-name">{displayName}</span>
            <span className="acct-email">{user?.email ?? ""}</span>
          </span>
        </div>
      </header>

      {payoutState === "unregistered" && (
        <section className="acct-section">
          <h2 className="acct-h2">{t("作品の反響")}</h2>
          <p className="acct-section-desc">{t("あなたの作品への反響")}</p>
          <div className="card acct-earn">
            {impactErr ? (
              <p className="acct-error">{t("作品の反響を確認できませんでした。")} {impactErr}</p>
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
                  <div className="acct-metric-desc">{t("ログイン済みの閲覧者数")}: {impact.viewUsers.toLocaleString("ja-JP")}</div>
                </div>
                <div className="acct-metric">
                  <div className="acct-metric-label">{t("他の人があなたの作品に対して使った累計額")}</div>
                  <div className="acct-metric-value">¥{impact.usageNominalYen.toLocaleString("ja-JP")}</div>
                </div>
              </div>
            )}
          </div>
          <p className="acct-earn-explainer">{t("計測を開始した2026年11月7日以降の実数です。")} {t("収益の受け取りには、下の受取口座の登録が必要です。")}</p>
        </section>
      )}
      {payoutState !== "unregistered" && (
      <section className="acct-section">
        <h2 className="acct-h2">{t("クリエイター収益")}</h2>
        <p className="acct-section-desc">{t("ワークフロー販売による収益状況")}</p>
        <div className="card acct-earn">
          {earningsErr ? (
            <p className="acct-error">{t("作者向けの支払い情報を表示できません:")} {earningsErr}</p>
          ) : !earnings ? (
            <div className="acct-skel-group" aria-label={t("読み込み中…")}>
              <span className="acct-skel" style={{ width: "26%", height: 12 }} />
              <span className="acct-skel" style={{ width: "40%", height: 38 }} />
              <span className="acct-skel" style={{ width: "32%", height: 12 }} />
            </div>
          ) : earnings.cashTenthsJpy == null ? (
            <p className="acct-error">{t("現金売上の残高を確認できません。")}</p>
          ) : (
            <>
              <div className="acct-metrics">
                <div className="acct-metric acct-metric-primary">
                  <div className="acct-metric-label">{t("出金可能額")}</div>
                  <div className="acct-metric-value">{t(formatCash(earnings.cashWithdrawableTenthsJpy))}</div>
                  <div className="acct-metric-desc">{t("現在受け取れる金額")}</div>
                </div>
                <div className="acct-metric">
                  <div className="acct-metric-label">{t("保留中の収益")}</div>
                  <div className="acct-metric-value">{t(formatCash(earnings.cashHeldTenthsJpy))}</div>
                  <div className="acct-metric-desc">{t("14日間の確認期間中")}</div>
                </div>
              </div>
              {earnings.balanceTenthsJpy > 0 && (
                <p className="acct-earn-foot">{t("旧クレジット販売分の作者残高: {{amount}}（現金売上とは別）", { amount: t(formatCash(earnings.balanceTenthsJpy)) })}</p>
              )}
            </>
          )}
        </div>
        {!earningsErr && earnings && earnings.cashTenthsJpy != null && (
          <p className="acct-earn-explainer">{t("販売から14日間は返金対応のため収益が保留されます。")}</p>
        )}
      </section>
      )}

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
                        : t("Stripeで受取口座を登録して、販売や利用報酬の収益を受け取れるようにしましょう。")}
                </p>
                <p className="acct-payout-note">
                  {payoutState === "unknown" ? t("時間をおいて再読み込みしてください。") : t("現在、この環境では出金は利用できません。")}
                </p>
              </div>
              {payoutState === "unknown" ? (
                <button className="btn acct-payout-cta" onClick={loadEarnings}>{t("再読み込み")}</button>
              ) : (
                <button className="btn btn-primary acct-payout-cta" onClick={startConnect} disabled={busy}>
                  {busy ? t("処理中…") : payoutState === "registered" ? t("受取口座・振込設定を管理") : payoutState === "incomplete" ? t("登録を完了する") : t("Stripeで受取口座を登録")}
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
            <p className="acct-error">{t("履歴を取得できませんでした。")} {historyErr}</p>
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
                          {Object.entries(e.lots).map(([lot, n]) => `${historyLotLabel(lot, t)} ${n > 0 ? "+" : ""}${n}`).join(" / ")}
                        </span>
                      )}
                    </span>
                    <span className={"acct-hist-amt" + (e.credits > 0 ? " pos" : "")}>{e.credits > 0 ? "+" : ""}{e.credits}</span>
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
    </div>
  );
}
