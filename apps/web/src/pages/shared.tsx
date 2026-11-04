import { useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Flag, Copy, Lock, LogIn } from "lucide-react";
import { studio, billing, type SharedResponse, type BillingCatalog } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { GraphPreview } from "../editor/graph-preview";

// Public shared view. The server already strips graph/prompts/asset URLs for
// anonymous and purchase_required access; the blur here is only a visual gate
// over server-safe placeholder metadata, never over hidden real content.
export function SharedPage() {
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const navigate = useNavigate();
  const [data, setData] = useState<SharedResponse | null>(null);
  const [error, setError] = useState("");
  const [buying, setBuying] = useState(false);
  const [purchaseCatalog, setPurchaseCatalog] = useState<BillingCatalog | null>(null);
  const [purchaseCatalogError, setPurchaseCatalogError] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const session = authClient.useSession();

  const load = () => studio.shared(workflowId).then(setData).catch((e) => setError(e.message ?? "開けませんでした"));
  useEffect(() => { load(); }, [workflowId, session.data]);

  useEffect(() => {
    let current = true;
    billing.catalog().then(c => { if (current) { setPurchaseCatalog(c); setPurchaseCatalogError(false); } })
      .catch(() => { if (current) { setPurchaseCatalog(null); setPurchaseCatalogError(true); } });
    return () => { current = false; };
  }, []);
  const marketplacePurchasesEnabled = purchaseCatalog?.marketplacePurchasesEnabled === true;
  const marketplacePurchaseNote = purchaseCatalog?.marketplacePurchaseNote?.trim() ||
    (purchaseCatalogError ? "ワークフロー購入の利用状況を確認できません。時間をおいて再度開いてください。" :
      purchaseCatalog ? "ワークフローの購入は現在利用できません。" : "ワークフロー購入の利用状況を確認しています。");

  if (error) return <div className="auth-wrap"><div className="card auth-card"><h2>このワークフローは開けません</h2><p className="muted">{error}</p></div></div>;
  if (!data) return <div className="auth-wrap"><span className="muted">読み込み中…</span></div>;

  const w = data.workflow;
  const locked = data.access !== "granted";
  const loggedIn = !!session.data;

  const buy = async () => {
    if (!marketplacePurchasesEnabled) { toast(marketplacePurchaseNote, true); return; }
    setBuying(true);
    try {
      await billing.purchaseWorkflow(workflowId);
      toast("購入しました。内容を表示できます。");
      await load();
    } catch (e: any) {
      toast(e.message ?? "購入に失敗しました", true);
    } finally {
      setBuying(false);
    }
  };

  const copy = async () => {
    try {
      const { workflow } = await studio.copyWorkflow(workflowId); // v3: missing refs hard-error (copy_refs_unavailable), surfaced via catch
      toast("自分のアカウントにコピーしました。");
      navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id } });
    } catch (e: any) {
      toast(e.message ?? "コピーに失敗しました", true);
    }
  };

  const report = async () => {
    const reason = reportReason.trim();
    if (!reason) return;
    setReportBusy(true);
    try {
      await studio.reportShared(workflowId, reason);
      toast("通報を受け付けました。");
      setReporting(false);
      setReportReason("");
    } catch (e: any) {
      toast(e.message ?? "通報に失敗しました", true);
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div className="share-wrap">
      <div className="share-top">
        <img src="/brand-mark.png" alt="" width={22} height={22} />
        <span className="grow">{w.name}</span>
        {w.priceCredits ? <span className="badge badge-paid">{w.priceCredits} クレジット</span> : <span className="badge badge-public">無料</span>}
        {data.access === "granted" && data.canCopy && (
          <button className="btn btn-sm btn-primary" onClick={copy}><Copy size={13} />コピーして編集</button>
        )}
        <button className="icon-btn" title="通報する" onClick={() => setReporting(true)}><Flag size={15} /></button>
      </div>
      <div className="share-body">
        {locked ? (
          <div className="locked-wrap">
            <div className="locked-canvas" aria-hidden>
              <GraphPreview graph={w.graph} placeholder />
            </div>
            <div className="card blur-card">
              <Lock size={22} />
              {data.access === "anonymous" && !(w.priceCredits && w.priceCredits > 0) ? (
                <>
                  <h2>ログインして中身を見る</h2>
                  <p className="muted" style={{ margin: 0 }}>このワークフローの構成とプロンプトは、ログインすると確認できます。</p>
                  <button className="btn btn-primary" onClick={() => navigate({ to: "/login", search: { next: `/w/${workflowId}` } })}><LogIn size={14} />ログイン / 無料登録</button>
                </>
              ) : data.access === "anonymous" ? (
                <>
                  <h2>このワークフローは有料です</h2>
                  <p className="muted" style={{ margin: 0 }}>{marketplacePurchasesEnabled ? `ログインして ${w.priceCredits} クレジットで購入すると、内容の閲覧とコピーができます。ログインだけでは閲覧できません。` : marketplacePurchaseNote}</p>
                  <button className="btn btn-primary" disabled={!marketplacePurchasesEnabled} onClick={() => navigate({ to: "/login", search: { next: `/w/${workflowId}` } })}><LogIn size={14} />ログインして購入</button>
                </>
              ) : !(w.priceCredits && w.priceCredits > 0) ? (
                // Incoherent server state (locked but no positive price): never offer a
                // 0-credit purchase or claim a price that is not there. Honest dead-end.
                <>
                  <h2>このワークフローは現在購入できません</h2>
                  <p className="muted" style={{ margin: 0 }}>販売設定が確認できないため、購入を案内できません。公開者にお問い合わせください。</p>
                </>
              ) : (
                <>
                  <h2>このワークフローは有料です</h2>
                  <p className="muted" style={{ margin: 0 }}>{marketplacePurchasesEnabled ? `${w.priceCredits} クレジットで購入すると、内容の閲覧とコピーができます。` : marketplacePurchaseNote}</p>
                  {loggedIn ? (
                    <button className="btn btn-accent" onClick={buy} disabled={buying || !marketplacePurchasesEnabled}>{buying ? "処理中…" : `${w.priceCredits} クレジットで購入`}</button>
                  ) : (
                    <button className="btn btn-primary" disabled={!marketplacePurchasesEnabled} onClick={() => navigate({ to: "/login", search: { next: `/w/${workflowId}` } })}><LogIn size={14} />ログインして購入</button>
                  )}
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
            <h2>このワークフローを通報</h2>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>著作権・肖像権の侵害、有名人に似せた画像、不適切な内容などを運営が確認します。</p>
            <textarea className="input" rows={3} placeholder="通報理由を入力してください" value={reportReason} onChange={(e) => setReportReason(e.target.value)} />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={() => setReporting(false)}>キャンセル</button>
              <button className="btn btn-sm btn-accent" onClick={report} disabled={reportBusy || !reportReason.trim()}>{reportBusy ? "送信中…" : "通報する"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
