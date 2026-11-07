import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Plus, Search, Workflow as WorkflowIcon } from "lucide-react";
import { studio, type Workflow } from "../api";
import { OptionMenu } from "../editor/option-menu";
import { toast } from "../toasts";
import { saleBadge } from "./shared";
import { useTranslation } from "react-i18next";
import { dateLocale } from "../i18n";

export function LibraryPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState("all");
  const [sort, setSort] = useState("recent");
  const visible = (workflows ?? []).filter(w => w.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && (visibility === "all" || (visibility==="updates"?w.sourcePublication?.hasUpdate:w.visibility === visibility))).sort((a,b) => sort === "name" ? a.name.localeCompare(b.name,"ja") : Date.parse(b.updatedAt)-Date.parse(a.updatedAt));

  useEffect(() => {
    studio.listWorkflows()
      .then((r) => setWorkflows(r.workflows))
      .catch((e) => { toast(e.message, true); setWorkflows([]); });
  }, []);

  const create = async () => {
    setCreating(true);
    try {
      const { workflow } = await studio.createWorkflow(t("無題のワークフロー"));
      navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id } });
    } catch (e: any) {
      toast(e.message ?? t("作成に失敗しました"), true);
      setCreating(false);
    }
  };

  return (
    <>
      <div className="dash-head">
        <div>
          <h1 className="page-title">{t("マイワークフロー")}</h1>
          <p className="page-sub">{t("ノードをつなげて、画像・動画・音声をひとつの流れで作れます。")}</p>
        </div>
        <button className="btn btn-primary" onClick={create} disabled={creating}><Plus size={15} />{t("新規ワークフロー")}</button>
      </div>
      <div className="library-search"><Search size={16}/><input aria-label={t("ワークフローを検索")} placeholder={t("ワークフローを検索…")} value={query} onChange={e=>setQuery(e.target.value)}/></div>
      <div className="library-filters"><OptionMenu title={t("公開範囲")} value={visibility} onChange={e=>setVisibility(e.target.value)}><option value="all">{t("すべて")}</option><option value="private">{t("非公開")}</option><option value="public">{t("公開中")}</option><option value="updates">{t("更新あり")}</option></OptionMenu><OptionMenu title={t("並び替え")} value={sort} onChange={e=>setSort(e.target.value)}><option value="recent">{t("更新日時順")}</option><option value="name">{t("名前順")}</option></OptionMenu></div>
      {workflows === null ? (
        <p className="muted">{t("読み込み中…")}</p>
      ) : workflows.length === 0 ? (
        <div className="empty-note">{t("まだワークフローがありません。「新規ワークフロー」から始めましょう。")}</div>
      ) : visible.length === 0 ? <div className="empty-note">{t("条件に一致するワークフローがありません。")}</div> : (
        <div className="grid-cards">
          {visible.map((w) => (
            <button key={w.id} className="flow-card" onClick={() => navigate({ to: "/studio/$workflowId", params: { workflowId: w.id } })}>
              <div className="flow-thumb">{w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" /> : <WorkflowIcon size={28} />}</div>
              <p className="flow-name" title={w.name}>{w.name}</p>
              {w.sourcePublication?.hasUpdate&&<span className="badge" role="button" tabIndex={0} onClick={e=>{e.stopPropagation();navigate({to:"/w/$workflowId",params:{workflowId:w.sourcePublication!.workflowId}})}} onKeyDown={e=>{if(e.key==="Enter"){e.stopPropagation();navigate({to:"/w/$workflowId",params:{workflowId:w.sourcePublication!.workflowId}})}}}>{t("更新あり・最新版を別コピーで取得")}</span>}
              <div className="flow-meta">
                <span>{new Date(w.updatedAt).toLocaleDateString(dateLocale())}</span>
                {w.visibility === "public"
                  ? (() => { const b = saleBadge(w.sale, w.priceCredits); return <span className={`badge ${b.paid ? "badge-paid" : "badge-public"}`}>{b.paid ? t("公開中・{{badge}}", { badge: t(b.text) }) : t("公開中")}</span>; })()
                  : <span className="badge">{t("非公開")}</span>}
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
