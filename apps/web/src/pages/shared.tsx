import { useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Flag, Copy, Lock, LogIn } from "lucide-react";
import { studio, billing, type SharedResponse, type WorkflowSale } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { GraphPreview } from "../editor/graph-preview";
import { useTranslation } from "react-i18next";

// Sale badge text from the server sale DTO only. A legacy credit price is never shown as
// cash-buyable and never converted; it reads as paid with no cash price set.
export function saleBadge(sale: WorkflowSale | undefined, legacyPriceCredits: number | undefined): { text: string; paid: boolean } {
  if (sale?.mode === "cash" && sale.amountJpy) return { text: `¥${sale.amountJpy.toLocaleString("ja-JP")}`, paid: true };
  if (sale?.mode === "legacy_credit") return { text: "有料・価格未設定", paid: true };
  if (sale?.mode === "free") return { text: "無料", paid: false };
  // Sale DTO absent (older server): fall back to the raw legacy field, honestly labeled.
  return (legacyPriceCredits ?? 0) > 0 ? { text: "有料・購入準備中", paid: true } : { text: "無料", paid: false };
}

// Public shared view. The server already strips graph/prompts/asset URLs for
// anonymous and purchase_required access; the blur here is only a visual gate
// over server-safe placeholder metadata, never over hidden real content.
export function SharedPage() {
  const { t } = useTranslation();
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const navigate = useNavigate();
  const [data, setData] = useState<SharedResponse | null>(null);
  const [error, setError] = useState("");
  const [reporting, setReporting] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [purchaseCap, setPurchaseCap] = useState<{ enabled: boolean; note?: string } | null>(null);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [purchaseError, setPurchaseError] = useState("");
  // Billing return state: the checkout success/cancel URL lands back here with
  // ?workflow_checkout=success|cancel&order=<id>. We read the REAL order status from
  // the server (never trusting the URL alone) and refresh access on payment.
  const [returnState, setReturnState] = useState<{ kind: "paid" | "processing" | "cancel" | "error"; text: string } | null>(null);
  const session = authClient.useSession();

  const load = () => studio.shared(workflowId).then(setData).catch((e) => setError(e.message ?? t("開けませんでした")));
  useEffect(() => { load(); }, [workflowId, session.data]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("workflow_checkout");
    const orderId = params.get("order");
    if (!outcome) return;
    // Strip the params first so a refresh does not re-run the return flow.
    window.history.replaceState(null, "", window.location.pathname);
    // A URL flag alone proves nothing: both outcomes verify the REAL order status from
    // the server before claiming anything about money.
    if (!orderId) {
      setReturnState(outcome === "cancel"
        ? { kind: "cancel", text: t("購入手続きは中断されました。") }
        : { kind: "error", text: t("購入結果を確認できませんでした。") });
      return;
    }
    billing.order(orderId)
      .then(({ order, purchased }) => {
        if (purchased || order.status === "paid") {
          // Real paid state beats either URL flag (e.g. payment landed before cancel).
          setReturnState({ kind: "paid", text: t("購入が完了しました。ワークフローを利用できます。") });
          load(); // refresh access: the buyer should now see the unlocked content
        } else if (order.status === "paid_reconcile") {
          setReturnState({ kind: "processing", text: t("購入を確認しています。反映まで少しお待ちください。") });
        } else if (outcome === "cancel") {
          // A pending/unpaid LOCAL order is NOT proof the provider collected nothing
          // (webhook lag, concurrent payment) - never claim "no charge". Neutral
          // interrupted wording; a real paid state above always wins.
          setReturnState({ kind: "cancel", text: t("購入手続きは中断されました。最新の状況はこのページで確認できます。") });
        } else {
          setReturnState({ kind: "processing", text: t("購入を確認しています。反映まで少しお待ちください。") });
        }
      })
      .catch(() => setReturnState(outcome === "cancel"
        ? { kind: "cancel", text: t("購入手続きは中断されました。") }
        : { kind: "error", text: t("購入結果を確認できませんでした。しばらくしてから開き直してください。") }));
  }, [workflowId]);

  const w = data?.workflow;
  const badge = saleBadge(w?.sale, w?.priceCredits);
  const loggedIn = !!session.data?.user;

  // Purchase capability is SERVER truth from the billing catalog; fetched only when a
  // logged-in viewer faces a purchasable paid workflow. Absent flag = disabled.
  useEffect(() => {
    if (!loggedIn || data?.access !== "purchase_required" || w?.sale?.mode !== "cash") return;
    billing.catalog()
      .then((c) => setPurchaseCap({ enabled: c.workflowPurchasesEnabled === true, note: c.workflowPurchaseNote }))
      .catch(() => setPurchaseCap({ enabled: false, note: t("購入機能の状態を確認できませんでした。") }));
  }, [loggedIn, data?.access, w?.sale?.mode]);

  if (error) return <div className="auth-wrap"><div className="card auth-card"><h2>{t("このワークフローは開けません")}</h2><p className="muted">{error}</p></div></div>;
  if (!data || !w) return <div className="auth-wrap"><span className="muted">読み込み中…</span></div>;

  const locked = data.access !== "granted";

  const copy = async () => {
    try {
      const { workflow } = await studio.copyWorkflow(workflowId); // v3: missing refs hard-error (copy_refs_unavailable), surfaced via catch
      toast(t("自分のアカウントにコピーしました。"));
      navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id } });
    } catch (e: any) {
      toast(e.message ?? t("コピーに失敗しました"), true);
    }
  };

  const purchase = async () => {
    setPurchaseBusy(true);
    setPurchaseError("");
    try {
      const { checkout } = await billing.workflowCheckout(workflowId);
      if (!checkout.url) throw new Error(t("購入ページを開けませんでした。"));
      window.location.href = checkout.url;
    } catch (e: any) {
      setPurchaseError(e.message ?? t("購入手続きを開始できませんでした"));
      setPurchaseBusy(false);
    }
  };

  const report = async () => {
    const reason = reportReason.trim();
    if (!reason) return;
    setReportBusy(true);
    try {
      await studio.reportShared(workflowId, reason);
      toast(t("通報を受け付けました。"));
      setReporting(false);
      setReportReason("");
    } catch (e: any) {
      toast(e.message ?? t("通報に失敗しました"), true);
    } finally {
      setReportBusy(false);
    }
  };

  const paid = badge.paid;

  return (
    <div className="share-wrap">
      {returnState && (
        <p className="muted" data-testid="checkout-return-state" style={{ margin: "8px 0", fontSize: 13, color: returnState.kind === "paid" ? "#2e9e5b" : returnState.kind === "error" ? "var(--danger, #e06060)" : "inherit" }}>
          {returnState.text}
        </p>
      )}
      <div className="share-top">
        <img src="/brand-mark.png" alt="" width={22} height={22} className="brand-img" />
        <span className="grow">{w.name}</span>
        <span className={`badge ${paid ? "badge-paid" : "badge-public"}`}>{badge.text}</span>
        {data.access === "granted" && data.canCopy && (
          <button className="btn btn-sm btn-primary" onClick={copy}><Copy size={13} />{t("コピーして編集")}</button>
        )}
        <button className="icon-btn" title={t("通報する")} onClick={() => setReporting(true)}><Flag size={15} /></button>
      </div>
      <div className="share-body">
        {locked ? (
          <div className="locked-wrap">
            <div className="locked-canvas" aria-hidden>
              <GraphPreview graph={w.graph} placeholder />
            </div>
            <div className="card blur-card">
              <Lock size={22} />
              {data.access === "anonymous" && !paid ? (
                <>
                  <h2>{t("ログインして中身を見る")}</h2>
                  <p className="muted" style={{ margin: 0 }}>{t("このワークフローの構成とプロンプトは、ログインすると確認できます。")}</p>
                  <button className="btn btn-primary" onClick={() => navigate({ to: "/login", search: { next: `/w/${workflowId}` } })}><LogIn size={14} />{t("ログイン / 無料登録")}</button>
                </>
              ) : data.access === "anonymous" && paid ? (
                <>
                  <h2>{t("有料のワークフローです")}</h2>
                  <p className="muted" style={{ margin: 0 }}>{w.sale?.status === "available" ? t("購入にはログインが必要です。購入前の内容は表示されません。") : (w.sale?.note ?? t("購入はまだ有効化されていません。購入前の内容は表示されません。"))}</p>
                  <button className="btn btn-primary" onClick={() => navigate({ to: "/login", search: { next: `/w/${workflowId}` } })}><LogIn size={14} />{w.sale?.status === "available" ? t("ログインして購入へ進む") : t("ログイン")}</button>
                </>
              ) : data.access === "purchase_required" && w.sale?.mode === "cash" ? (
                <>
                  <h2>{t("有料のワークフローです（{{badge}}）", { badge: t(badge.text) })}</h2>
                  <p className="muted" style={{ margin: 0 }}>{t("購入後に中身を確認でき、自分のアカウントにコピーして編集できます。生成用クレジットでは購入できません。")}</p>
                  {returnState?.kind === "processing" ? (
                    // An order is being confirmed; the server reuses the pending order, but
                    // the UI must not invite paying again while it settles.
                    <button className="btn btn-primary" disabled>{t("購入を確認しています…")}</button>
                  ) : purchaseCap?.enabled ? (
                    <button className="btn btn-primary" onClick={purchase} disabled={purchaseBusy}>
                      {purchaseBusy ? t("購入ページへ移動中…") : t("購入する（{{price}}）", { price: t(badge.text) })}
                    </button>
                  ) : (
                    <>
                      <button className="btn btn-primary" disabled>{t("購入は準備中")}</button>
                      <p className="muted" style={{ margin: 0, fontSize: 12 }}>{purchaseCap === null ? t("購入機能の状態を確認しています…") : (purchaseCap.note ?? t("購入はまだ有効化されていません。"))}</p>
                    </>
                  )}
                  {purchaseError && <p className="muted" style={{ margin: 0, fontSize: 12, color: "var(--danger, #e06060)" }}>{purchaseError}</p>}
                </>
              ) : data.access === "purchase_required" ? (
                <>
                  <h2>{t("現在、購入できません")}</h2>
                  <p className="muted" style={{ margin: 0 }}>{w.sale?.note ?? t("このワークフローの現金価格が未設定のため、購入できません。購入前の内容は表示されません。")}</p>
                  <button className="btn btn-primary" disabled>{t("購入は準備中")}</button>
                </>
              ) : (
                <>
                  <h2>{t("現在、この内容は表示できません")}</h2>
                  <p className="muted" style={{margin:0}}>{t("公開状態や利用権限を確認できません。時間をおいて再度開いてください。")}</p>
                </>
              )}
            </div>
          </div>
        ) : (
          <GraphPreview graph={w.graph} />
        )}
      </div>
      {reporting && (
        <div className="dialog-veil" onClick={() => setReporting(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h2>{t("このワークフローを通報")}</h2>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t("著作権・肖像権の侵害、有名人に似せた画像、不適切な内容などを運営が確認します。")}</p>
            <textarea className="input" rows={3} placeholder={t("通報理由を入力してください")} value={reportReason} onChange={(e) => setReportReason(e.target.value)} />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={() => setReporting(false)}>{t("キャンセル")}</button>
              <button className="btn btn-sm btn-accent" onClick={report} disabled={reportBusy || !reportReason.trim()}>{reportBusy ? t("送信中…") : t("通報する")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
