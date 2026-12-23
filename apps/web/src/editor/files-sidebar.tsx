import { useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";
import {
  AudioLines,
  ChevronDown,
  ChevronRight,
  Download,
  FileImage,
  FileText,
  Film,
  Folder,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { studio } from "../api";
import { FILE_LIBRARY_DRAG_TYPE, fileLibraryDragData } from "./files-library-contract";
import type { FileLibraryAsset, FileLibraryLoader } from "./files-library-contract";
import { useFilesLibrary } from "./use-files-library";
import { VeilDialog } from "./veil-dialog";
import { useTranslation } from "react-i18next";
import "./files-sidebar.css";

export type FilesSidebarProps = {
  contextKey: string;
  loadPage: FileLibraryLoader;
  active: boolean;
  currentWorkflowId: string;
  onClose: () => void;
  onSelect?: (asset: FileLibraryAsset) => void;
  onSaveAsset?: (asset: FileLibraryAsset) => void;
  onDragAsset?: (asset: FileLibraryAsset | null) => void;
  onUpload?: () => void;
  uploadDisabledReason?: string;
  onDropFiles?: (files: File[]) => void;
  reloadSignal?: number;
  generatedDropsEnabled?: boolean;
  reuseEnabled?: boolean;
  creationAvailable?: boolean;
};

// Project folder key: assets keep their owning workflow id; uploads and legacy rows
// without one go to a plain "その他のファイル" bucket. No media is duplicated.
const OTHER_FOLDER = "__other__";
const folderKeyOf = (asset: FileLibraryAsset) => asset.workflowId ?? OTHER_FOLDER;

type DeleteDialog = {
  asset: FileLibraryAsset;
  // null = still loading the reference check; a file in use is never deletable
  // from here, the dialog lists the workflows instead.
  references: { workflowId: string; name: string }[] | null;
  busy: boolean;
  error: string | null;
};

// Sibling of the canvas in a flex row, NOT a modal or canvas overlay.
export function FilesSidebar({
  contextKey,
  loadPage,
  active,
  currentWorkflowId,
  onClose,
  onSelect,
  onDragAsset,
  onUpload,
  uploadDisabledReason,
  onDropFiles,
  reloadSignal,
  generatedDropsEnabled = false,
  reuseEnabled = false,
  creationAvailable = true,
}: FilesSidebarProps) {
  const { t } = useTranslation();
  const library = useFilesLibrary({ contextKey, loadPage, active });
  const [searchOpen, setSearchOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [failedPreviews, setFailedPreviews] = useState<Set<string>>(() => new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialog | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (reloadSignal) void library.reload();
  }, [reloadSignal]);
  const [clock, setClock] = useState(Date.now);
  const [workflowNames, setWorkflowNames] = useState<Map<string, string>>(() => new Map());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const now = Date.now();
      setClock(now);
      const times = library.assets
        .flatMap((a) => [Date.parse(a.previewExpiresAt), a.expiresAt ? Date.parse(a.expiresAt) : Infinity])
        .filter((t) => Number.isFinite(t) && t > now);
      if (times.length) timer = setTimeout(schedule, Math.max(1, Math.min(60_000, Math.min(...times) - now + 1)));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [library.assets]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // Folder labels come from the user's own workflows only; ownership/privacy untouched.
    studio
      .listWorkflows()
      .then((r) => {
        if (!cancelled) setWorkflowNames(new Map(r.workflows.map((w) => [w.id, w.name])));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active]);
  useEffect(() => {
    if (menuFor || deleteDialog) {
      const close = () => setMenuFor(null);
      window.addEventListener("pointerdown", close);
      return () => window.removeEventListener("pointerdown", close);
    }
  }, [menuFor, deleteDialog]);
  if (!active) return null;
  const query = search.toLocaleLowerCase();
  const searching = query.length > 0;
  const matches = (a: FileLibraryAsset) => a.name.toLocaleLowerCase().includes(query);
  const visible = library.assets.filter(matches);
  const groupOrder: string[] = [];
  const groups = new Map<string, FileLibraryAsset[]>();
  // The current workflow's folder always renders first and expanded, even while
  // empty: it is the visible home for this project's files (user 2026-11-07).
  if (!searching) {
    groups.set(currentWorkflowId, []);
    groupOrder.push(currentWorkflowId);
  }

  for (const asset of visible) {
    const key = folderKeyOf(asset);
    if (!groups.has(key)) {
      groups.set(key, []);
      groupOrder.push(key);
    }

    groups.get(key)!.push(asset);
  }

  groupOrder.sort((a, b) =>
    a === currentWorkflowId ? -1 : b === currentWorkflowId ? 1 : a === OTHER_FOLDER ? 1 : b === OTHER_FOLDER ? -1 : 0,
  );
  const isOpen = (key: string) => (searching ? groups.get(key)!.length > 0 : !collapsed.has(key));
  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const folderLabel = (key: string) => {
    if (key === OTHER_FOLDER) return t("その他のファイル");
    return workflowNames.get(key) ?? t("名称未設定");
  };
  const startDrag = (event: DragEvent<HTMLButtonElement>, asset: FileLibraryAsset) => {
    const raw =
      !reuseEnabled || (asset.source === "generated" && !generatedDropsEnabled)
        ? null
        : fileLibraryDragData(asset, contextKey);
    if (!raw) {
      event.preventDefault();
      return;
    }

    event.dataTransfer.clearData();
    event.dataTransfer.setData(FILE_LIBRARY_DRAG_TYPE, raw);
    event.dataTransfer.effectAllowed = "copy";
    setDraggingId(asset.id);
    onDragAsset?.(asset);
  };
  // Download (user 2026-11-08): every listed file is already saved; the row
  // action downloads the owner's own bytes (server issues an attachment URL).
  const downloadFile = (asset: FileLibraryAsset) => {
    setMenuFor(null);
    const a = document.createElement("a");
    a.href = `/api/studio/assets/${asset.id}/download`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  // Delete from the Files panel (user 2026-11-08): check actual workflow
  // references first; a referenced file shows the warning and cannot be deleted
  // here until the user removes it from those workflows.
  const beginDelete = async (asset: FileLibraryAsset) => {
    setMenuFor(null);
    setDeleteDialog({ asset, references: null, busy: false, error: null });
    try {
      const r = await studio.assetReferences(asset.id);
      setDeleteDialog((s) => (s && s.asset.id === asset.id ? { ...s, references: r.references } : s));
    } catch (error) {
      setDeleteDialog((s) =>
        s && s.asset.id === asset.id
          ? { ...s, references: null, error: error instanceof Error ? error.message : t("削除に失敗しました。") }
          : s,
      );
    }
  };
  const confirmDelete = async () => {
    if (!deleteDialog || deleteDialog.busy || deleteDialog.references === null || deleteDialog.references.length > 0)
      return;
    setDeleteDialog((s) => (s ? { ...s, busy: true, error: null } : s));
    try {
      await studio.deleteAsset(deleteDialog.asset.id);
      setDeleteDialog(null);
      void library.reload();
    } catch (error) {
      setDeleteDialog((s) =>
        s ? { ...s, busy: false, error: error instanceof Error ? error.message : t("削除に失敗しました。") } : s,
      );
    }
  };
  const renderAsset = (asset: FileLibraryAsset) => {
    const failed = failedPreviews.has(asset.id + ":" + asset.previewUrl);
    const expired =
      Date.parse(asset.previewExpiresAt) <= clock || (asset.expiresAt !== null && Date.parse(asset.expiresAt) <= clock);
    const ready =
      reuseEnabled &&
      (asset.source !== "generated" || generatedDropsEnabled) &&
      !!fileLibraryDragData(asset, contextKey);
    const reason = !creationAvailable
      ? asset.name
      : failed
        ? t("プレビューを読み込めません。ファイル一覧を更新してください。")
        : !reuseEnabled
          ? t("再利用は現在確認中です")
          : expired
            ? t("プレビュー期限切れです。 一覧を更新.")
            : asset.source === "generated" && !generatedDropsEnabled
              ? t("生成ファイルの再利用は現在確認中です")
              : (asset.unavailableReason ?? asset.name);
    return (
      <div className="flow-files-item" key={asset.id}>
        <button
          type="button"
          className={`flow-files-row${draggingId === asset.id ? " is-dragging" : ""}`}
          draggable={ready}
          aria-disabled={!ready}
          title={reason}
          onDragStart={(e) => startDrag(e, asset)}
          onDragEnd={() => {
            setDraggingId(null);
            onDragAsset?.(null);
          }}
          onClick={() => {
            if (ready) onSelect?.(asset);
          }}
        >
          <span className="flow-files-thumb">
            {asset.kind === "image" && !expired && !failed ? (
              <img
                src={asset.previewUrl}
                alt=""
                loading="lazy"
                draggable={false}
                onError={() =>
                  setFailedPreviews((previous) => new Set([...previous, asset.id + ":" + asset.previewUrl]))
                }
              />
            ) : asset.kind === "video" ? (
              <Film size={15} />
            ) : asset.kind === "audio" ? (
              <AudioLines size={15} />
            ) : asset.kind === "document" || asset.kind === "midi" ? (
              <FileText size={15} />
            ) : (
              <FileImage size={15} />
            )}
          </span>
          <span className="flow-files-name">{asset.name}</span>
          <span className={`flow-files-badge${asset.source === "generated" ? " is-generated" : ""}`}>
            {asset.source === "generated" ? t("生成") : t("アップロード")}
          </span>
          {(failed || (creationAvailable && !ready)) && (
            <span
              className="flow-files-unavailable"
              aria-label={expired ? t("プレビュー期限切れです。 一覧を更新.") : t("現在の入力には利用できません")}
            >
              !
            </span>
          )}
        </button>
        <button
          type="button"
          className="flow-files-menu-btn"
          aria-label={t("ファイルメニュー")}
          aria-expanded={menuFor === asset.id}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setMenuFor((m) => (m === asset.id ? null : asset.id));
          }}
        >
          <MoreHorizontal size={14} />
        </button>
        {menuFor === asset.id && (
          <div className="flow-files-menu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" role="menuitem" onClick={() => downloadFile(asset)}>
              <Download size={13} />
              {t("ダウンロード")}
            </button>
            <button type="button" role="menuitem" className="is-danger" onClick={() => void beginDelete(asset)}>
              <Trash2 size={13} />
              {t("削除")}
            </button>
          </div>
        )}
      </div>
    );
  };
  const refs = deleteDialog?.references ?? null;
  return (
    <aside
      className="flow-files"
      aria-label={t("ファイル")}
      onKeyDown={(event) => {
        if (event.key === "Delete" || event.key === "Backspace") event.stopPropagation();
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        onDropFiles?.([...event.dataTransfer.files]);
      }}
    >
      <header className="flow-files-heading">
        <h2>{t("ファイル")}</h2>
        <div>
          <button
            type="button"
            aria-label={t("アップロード")}
            title={uploadDisabledReason ?? t("アップロード")}
            disabled={!onUpload || !!uploadDisabledReason}
            onClick={onUpload}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            aria-label={t("ファイルを検索")}
            aria-expanded={searchOpen}
            onClick={() => {
              setSearchOpen((v) => !v);
              setTimeout(() => searchInput.current?.focus(), 0);
            }}
          >
            <Search size={15} />
          </button>
          <button type="button" aria-label={t("ファイルを閉じる")} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>
      {searchOpen && (
        <div className="flow-files-search">
          <Search size={14} />
          <input
            ref={searchInput}
            aria-label={t("読み込み済みファイルを検索")}
            placeholder={t("ファイルを検索")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button type="button" aria-label={t("検索をクリア")} onClick={() => setSearch("")}>
              <X size={13} />
            </button>
          )}
        </div>
      )}
      {!reuseEnabled && creationAvailable && (
        <p className="flow-files-status" role="status">
          {t("表示のみ。入力としての再利用は確認中です。")}
        </p>
      )}
      {searchOpen && <p className="flow-files-status">{t("読み込み済みのファイルだけを検索します。")}</p>}
      {library.assets.some((a) => failedPreviews.has(a.id + ":" + a.previewUrl)) && (
        <div className="flow-files-status" role="status">
          {t("プレビューを読み込めません。")}
          <button type="button" onClick={() => void library.reload()}>
            {t("一覧を更新")}
          </button>
        </div>
      )}
      <div className="flow-files-list" aria-busy={library.loading}>
        {library.error && (
          <div className="flow-files-status" role="alert">
            <p>{library.error}</p>
            <button type="button" onClick={() => void library.reload()}>
              {t("一覧を更新")}
            </button>
          </div>
        )}
        {!library.loading && !library.error && !visible.length && (
          <p className="flow-files-status">{search ? t("一致するファイルはありません") : t("ファイルはありません")}</p>
        )}
        {groupOrder.map((key) => {
          const assets = groups.get(key)!;
          if (searching && !assets.length) return null;
          const open = isOpen(key);
          return (
            <section className="flow-files-folder" key={key}>
              <button type="button" className="flow-files-folder-head" aria-expanded={open} onClick={() => toggle(key)}>
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <Folder size={13} />
                <span className="flow-files-folder-name">{folderLabel(key)}</span>
                <span className="flow-files-folder-count">{assets.length}</span>
              </button>
              {open && assets.map(renderAsset)}
            </section>
          );
        })}
        {library.assets.some(
          (a) => Date.parse(a.previewExpiresAt) <= clock || (a.expiresAt !== null && Date.parse(a.expiresAt) <= clock),
        ) && (
          <div className="flow-files-status" role="status">
            {t("プレビュー期限切れです。")}{" "}
            <button type="button" onClick={() => void library.reload()}>
              {t("一覧を更新")}
            </button>
          </div>
        )}
        {library.loading && (
          <p className="flow-files-status" role="status">
            {t("読み込み中…")}
          </p>
        )}
        {library.nextCursor && !library.loading && !library.error && (
          <button type="button" className="flow-files-more" onClick={() => void library.loadMore()}>
            {t("さらに読み込む")}
          </button>
        )}
      </div>
      {deleteDialog && (
        <VeilDialog
          label={t("ファイルを削除")}
          onClose={() => {
            if (!deleteDialog.busy) setDeleteDialog(null);
          }}
        >
          <h2>
            {refs !== null && refs.length > 0 ? t("このファイルは削除できません") : t("ファイルを削除しますか？")}
          </h2>
          <p className="flow-files-dialog-name">{deleteDialog.asset.name}</p>
          {refs === null && !deleteDialog.error && (
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              {t("読み込み中…")}
            </p>
          )}
          {refs !== null && refs.length > 0 && (
            <>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                {t(
                  "このファイルは次のワークフローで使用されているため、ここからは削除できません。先にワークフロー内のノードから削除してください。",
                )}
              </p>
              <ul className="flow-files-dialog-refs">
                {refs.map((r) => (
                  <li key={r.workflowId}>{r.name}</li>
                ))}
              </ul>
            </>
          )}
          {refs !== null && refs.length === 0 && (
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              {t("この操作は取り消せません。")}
            </p>
          )}
          {deleteDialog.error && (
            <p className="flow-files-dialog-error" role="alert">
              {deleteDialog.error}
            </p>
          )}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDeleteDialog(null)}
              disabled={deleteDialog.busy}
            >
              {refs !== null && refs.length > 0 ? t("閉じる") : t("キャンセル")}
            </button>
            {refs !== null && refs.length === 0 && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void confirmDelete()}
                disabled={deleteDialog.busy}
              >
                {t("削除する")}
              </button>
            )}
          </div>
        </VeilDialog>
      )}
    </aside>
  );
}
