import {SubscriptionWall} from "../subscription-access";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Flag } from "lucide-react";
import { studio, type Graph, type SharedResponse } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { GraphPreview } from "../editor/graph-preview";
import { useTranslation } from "react-i18next";

// Public shared view. CVS #83: the locked view renders the REAL publication
// canvas (graph + media through the public proxy) under the wall's
// frontend-only blur - no more fake placeholder. A viewer who removes the blur
// can read the publication, which the owner already published; running it
// still takes their own login + plan + credits.
// Logged-in viewers with access never see a read-only canvas: owners land in
// their workflow, everyone else lands in an automatic copy (an earlier copy
// from the same link is reused, never duplicated).
function hydrateGraph(graph: Graph | undefined, manifest: { id: string; kind: string; url: string }[] | undefined): Graph | undefined {
  if (!graph) return graph;
  const byId = new Map((manifest ?? []).map((a) => [a.id, a]));
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const d: any = { ...n.data };
      const assetId = d.kind === "upload" ? d.assetId : (d.selectedAssetId ?? d.assetId);
      const asset = assetId ? byId.get(String(assetId)) : undefined;
      if (asset) { d.outputUrl = asset.url; d.outputKind = asset.kind; d.uploadResolved = true; }
      return { ...n, data: d };
    }),
  };
}

export function SharedPage() {
  const { t } = useTranslation();
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const navigate = useNavigate();
  const [data, setData] = useState<SharedResponse | null>(null);
  const [error, setError] = useState("");
  const [reporting, setReporting] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyStarted = useRef(false);
  const session = authClient.useSession();

  const load = () => studio.shared(workflowId).then(setData).catch((e) => setError(e.message ?? t("開けませんでした")));
  useEffect(() => { load(); }, [workflowId, session.data]);

  const w = data?.workflow;
  const granted = data?.access === "granted";
  const userId = session.data?.user?.id ?? null;

  // CVS #83 item 4: a shared link opens the viewer's own copy automatically.
  useEffect(() => {
    if (!data || !w || !granted || !userId) return;
    if ((w as { ownerId?: string }).ownerId === userId) {
      navigate({ to: "/studio/$workflowId", params: { workflowId: w.id }, replace: true });
      return;
    }
    if (data.existingCopyId) {
      navigate({ to: "/studio/$workflowId", params: { workflowId: data.existingCopyId }, replace: true });
      return;
    }
    if (copyStarted.current) return;
    copyStarted.current = true;
    setCopying(true);
    studio.copyWorkflow(w.id).then(({ workflow }) => {
      toast(t("自分のアカウントにコピーしました。"));
      navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id }, replace: true });
    }).catch((e: any) => {
      // copy_refs_unavailable (missing source assets) or a missing plan: fall
      // back to the locked view and say why, never loop the copy attempt.
      setCopying(false);
      setCopyFailed(true);
      toast(e.message ?? t("コピーに失敗しました"), true);
    });
  }, [data, w, granted, userId, navigate, t]);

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

  if (error) return <div className="auth-wrap"><div className="card auth-card"><h2>{t("このワークフローは開けません")}</h2><p className="muted">{error}</p></div></div>;
  if (!data || !w) return <div className="auth-wrap"><span className="muted">読み込み中…</span></div>;

  // Auto-copy in flight (granted non-owner): brief interstitial while the copy lands.
  if (granted && userId && (w as { ownerId?: string }).ownerId !== userId && !copyFailed) {
    return <div className="auth-wrap"><span className="muted" role="status">{copying ? t("ワークフローをコピーしています…") : t("読み込み中…")}</span></div>;
  }

  const graph = hydrateGraph(w.graph as Graph | undefined, (w as { assets?: { id: string; kind: string; url: string }[] }).assets);

  return (
    <div className="share-wrap">
      <div className="share-top">
        <img src="/brand-mark.png" alt="" width={22} height={22} className="brand-img" />
        <span className="grow">{w.name}</span>
        <button className="icon-btn" title={t("通報する")} onClick={() => setReporting(true)}><Flag size={15} /></button>
      </div>
      <div className="share-body">
        <div className="locked-wrap">
          <div className="locked-canvas" aria-hidden>
            <GraphPreview graph={graph} placeholder={!graph} />
          </div>
          <SubscriptionWall canvasGraph={graph} />
        </div>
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
