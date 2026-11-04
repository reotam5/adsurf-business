import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Plus, Workflow as WorkflowIcon } from "lucide-react";
import { studio, type Workflow } from "../api";
import { toast } from "../toasts";

export function LibraryPage() {
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    studio.listWorkflows()
      .then((r) => setWorkflows(r.workflows))
      .catch((e) => { toast(e.message, true); setWorkflows([]); });
  }, []);

  const create = async () => {
    setCreating(true);
    try {
      const { workflow } = await studio.createWorkflow("無題のワークフロー");
      navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id } });
    } catch (e: any) {
      toast(e.message ?? "作成に失敗しました", true);
      setCreating(false);
    }
  };

  return (
    <>
      <div className="dash-head">
        <div>
          <h1 className="page-title">マイワークフロー</h1>
          <p className="page-sub">ノードをつなげて、画像・動画・音声をひとつの流れで作れます。</p>
        </div>
        <button className="btn btn-primary" onClick={create} disabled={creating}><Plus size={15} />新規ワークフロー</button>
      </div>
      {workflows === null ? (
        <p className="muted">読み込み中…</p>
      ) : workflows.length === 0 ? (
        <div className="empty-note">まだワークフローがありません。「新規ワークフロー」から始めましょう。</div>
      ) : (
        <div className="grid-cards">
          {workflows.map((w) => (
            <button key={w.id} className="flow-card" onClick={() => navigate({ to: "/studio/$workflowId", params: { workflowId: w.id } })}>
              <div className="flow-thumb">{w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" /> : <WorkflowIcon size={28} />}</div>
              <p className="flow-name">{w.name}</p>
              <div className="flow-meta">
                <span>{new Date(w.updatedAt).toLocaleDateString("ja-JP")}</span>
                {w.visibility === "public"
                  ? <span className={`badge ${w.priceCredits > 0 ? "badge-paid" : "badge-public"}`}>{w.priceCredits > 0 ? `販売中 ${w.priceCredits} cr` : "公開中"}</span>
                  : <span className="badge">非公開</span>}
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
