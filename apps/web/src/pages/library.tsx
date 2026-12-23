import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { MoreHorizontal, Plus, Search, Workflow as WorkflowIcon } from "lucide-react";
import { McpSetup } from "../mcp-setup";
import { studio, type Workflow } from "../api";
import { OptionMenu } from "../editor/option-menu";
import { toast } from "../toasts";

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
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<Workflow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Workflow | null>(null);
  const [draftName, setDraftName] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const visible = (workflows ?? [])
    .filter(
      (w) =>
        w.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) &&
        (visibility === "all" ||
          (visibility === "updates" ? w.sourcePublication?.hasUpdate : w.visibility === visibility)),
    )
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name, "ja") : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );

  useEffect(() => {
    studio
      .listWorkflows()
      .then((r) => setWorkflows(r.workflows))
      .catch((e) => {
        toast(e.message, true);
        setWorkflows([]);
      });
  }, []);

  useEffect(() => {
    if (!menuFor) return;
    const onDoc = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.(".flow-menu-wrap")) setMenuFor(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuFor(null);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuFor]);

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

  const openWorkflow = (id: string) => navigate({ to: "/studio/$workflowId", params: { workflowId: id } });

  const saveRename = async () => {
    if (!renameTarget) return;
    const name = draftName.trim();
    if (!name) return;
    setActionBusy(true);
    try {
      const { workflow } = await studio.renameWorkflow(renameTarget.id, name);
      setWorkflows((ws) =>
        (ws ?? []).map((x) =>
          x.id === workflow.id
            ? { ...x, name: workflow.name, updatedAt: workflow.updatedAt, version: workflow.version }
            : x,
        ),
      );
      toast(t("名前を変更しました"));
      setRenameTarget(null);
    } catch (e: any) {
      toast(e.message ?? t("名前を変更できませんでした"), true);
    } finally {
      setActionBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setActionBusy(true);
    try {
      await studio.deleteWorkflow(deleteTarget.id);
      setWorkflows((ws) => (ws ?? []).filter((x) => x.id !== deleteTarget.id));
      toast(t("削除しました"));
      setDeleteTarget(null);
    } catch (e: any) {
      toast(e.message ?? t("削除に失敗しました"), true);
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <>
      <div className="dash-head">
        <div>
          <h1 className="page-title">{t("マイワークフロー")}</h1>
          <p className="page-sub">{t("ノードをつなげて、画像・動画・音声をひとつの流れで作れます。")}</p>
        </div>
        <div className="mcp-head-actions">
          <McpSetup />
          <button className="btn btn-primary" onClick={create} disabled={creating}>
            <Plus size={15} />
            {t("新規ワークフロー")}
          </button>
        </div>
      </div>
      <div className="library-search">
        <Search size={16} />
        <input
          aria-label={t("ワークフローを検索")}
          placeholder={t("ワークフローを検索…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="library-filters">
        <OptionMenu title={t("公開範囲")} value={visibility} onChange={(e) => setVisibility(e.target.value)}>
          <option value="all">{t("すべて")}</option>
          <option value="private">{t("非公開")}</option>
          <option value="public">{t("公開中")}</option>
          <option value="updates">{t("更新あり")}</option>
        </OptionMenu>
        <OptionMenu title={t("並び替え")} value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="recent">{t("更新日時順")}</option>
          <option value="name">{t("名前順")}</option>
        </OptionMenu>
      </div>
      {workflows === null ? (
        <p className="muted">{t("読み込み中…")}</p>
      ) : workflows.length === 0 ? (
        <div className="empty-note">{t("まだワークフローがありません。「新規ワークフロー」から始めましょう。")}</div>
      ) : visible.length === 0 ? (
        <div className="empty-note">{t("条件に一致するワークフローがありません。")}</div>
      ) : (
        <div className="grid-cards">
          {visible.map((w) => (
            <div
              key={w.id}
              className="flow-card"
              role="button"
              tabIndex={0}
              onClick={() => openWorkflow(w.id)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  openWorkflow(w.id);
                }
              }}
            >
              <div className="flow-menu-wrap">
                <button
                  type="button"
                  className="flow-menu-btn"
                  aria-label={t("ワークフローメニュー")}
                  aria-haspopup="menu"
                  aria-expanded={menuFor === w.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuFor((m) => (m === w.id ? null : w.id));
                  }}
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </button>
                {menuFor === w.id && (
                  <ul className="flow-menu" role="menu">
                    <li>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuFor(null);
                          setRenameTarget(w);
                          setDraftName(w.name);
                        }}
                      >
                        {t("名前を変更")}
                      </button>
                    </li>
                    <li>
                      <button
                        type="button"
                        role="menuitem"
                        className="flow-menu-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuFor(null);
                          setDeleteTarget(w);
                        }}
                      >
                        {t("削除")}
                      </button>
                    </li>
                  </ul>
                )}
              </div>
              <div className="flow-thumb">
                {w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" /> : <WorkflowIcon size={28} />}
              </div>
              <p className="flow-name" title={w.name}>
                {w.name}
              </p>
              {w.sourcePublication?.hasUpdate && (
                <span
                  className="badge"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate({ to: "/w/$workflowId", params: { workflowId: w.sourcePublication!.workflowId } });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.stopPropagation();
                      navigate({ to: "/w/$workflowId", params: { workflowId: w.sourcePublication!.workflowId } });
                    }
                  }}
                >
                  {t("更新あり・最新版を別コピーで取得")}
                </span>
              )}
              <div className="flow-meta">
                <span>{new Date(w.updatedAt).toLocaleDateString(dateLocale())}</span>
                {w.visibility === "public" ? (
                  <span className="badge badge-public">{t("公開中")}</span>
                ) : (
                  <span className="badge">{t("非公開")}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {renameTarget && (
        <div
          className="shell-modal-veil"
          onClick={() => {
            if (!actionBusy) setRenameTarget(null);
          }}
        >
          <div
            className="shell-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t("名前を変更")}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="shell-modal-title">{t("名前を変更")}</h2>
            <input
              className="shell-modal-input"
              value={draftName}
              maxLength={200}
              autoFocus
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void saveRename();
                }

                if (e.key === "Escape") setRenameTarget(null);
              }}
            />
            <div className="shell-modal-actions">
              <button className="btn" disabled={actionBusy} onClick={() => setRenameTarget(null)}>
                {t("キャンセル")}
              </button>
              <button
                className="btn btn-primary"
                disabled={actionBusy || !draftName.trim()}
                onClick={() => void saveRename()}
              >
                {t("保存")}
              </button>
            </div>
          </div>
        </div>
      )}
      {deleteTarget && (
        <div
          className="shell-modal-veil"
          onClick={() => {
            if (!actionBusy) setDeleteTarget(null);
          }}
        >
          <div
            className="shell-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t("ワークフローを削除")}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="shell-modal-title">{t("ワークフローを削除")}</h2>
            <p className="shell-modal-text">
              {t("「{{name}}」を削除しますか？この操作は取り消せません。", { name: deleteTarget.name })}
            </p>
            <div className="shell-modal-actions">
              <button className="btn" disabled={actionBusy} onClick={() => setDeleteTarget(null)}>
                {t("キャンセル")}
              </button>
              <button className="btn btn-primary" disabled={actionBusy} onClick={() => void confirmDelete()}>
                {t("削除")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
