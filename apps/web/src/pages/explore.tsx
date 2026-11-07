import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Workflow as WorkflowIcon } from "lucide-react";
import { studio, type Workflow } from "../api";
import { saleBadge } from "./shared";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

export function ExplorePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);

  useEffect(() => {
    studio.marketplace()
      .then((r) => setWorkflows(r.workflows))
      .catch((e) => { toast(e.message, true); setWorkflows([]); });
  }, []);

  return (
    <>
      <h1 className="page-title">{t("みんなのワークフロー")}</h1>
      <p className="page-sub">{t("公開されたワークフローを開いて、自分用にコピーして使えます。")}</p>
      {workflows === null ? (
        <p className="muted">{t("読み込み中…")}</p>
      ) : workflows.length === 0 ? (
        <div className="empty-note">{t("公開されているワークフローはまだありません。")}</div>
      ) : (
        <div className="grid-cards">
          {workflows.map((w) => (
            <button key={w.id} className="flow-card" onClick={() => navigate({ to: "/w/$workflowId", params: { workflowId: w.id } })}>
              <div className="flow-thumb">{w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" /> : <WorkflowIcon size={28} />}</div>
              <p className="flow-name">{w.name}</p>
              <div className="flow-meta">
                <span>{w.authorName ?? t("作者不明")}</span>
                {(() => { const b = saleBadge(w.sale, w.priceCredits); return <span className={`badge ${b.paid ? "badge-paid" : "badge-public"}`}>{b.text}</span>; })()}
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
