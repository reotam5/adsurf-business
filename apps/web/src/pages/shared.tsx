import {SubscriptionWall} from "../subscription-access";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Flag, Copy } from "lucide-react";
import { studio, type SharedResponse } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { GraphPreview } from "../editor/graph-preview";
import { useTranslation } from "react-i18next";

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
  const session = authClient.useSession();

  const load = () => studio.shared(workflowId).then(setData).catch((e) => setError(e.message ?? t("開けませんでした")));
  useEffect(() => { load(); }, [workflowId, session.data]);

  const w=data?.workflow;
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


  return (
    <div className="share-wrap">
      <div className="share-top">
        <img src="/brand-mark.png" alt="" width={22} height={22} className="brand-img" />
        <span className="grow">{w.name}</span>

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
            <SubscriptionWall/>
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
