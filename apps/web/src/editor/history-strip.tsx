import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines } from "lucide-react";
import { studio, type Run } from "../api";

/** HIS: selectable generation-history strip rendered between the node label
 *  and its media area (ElevenLabs-style previous generations on top of the
 *  node). Lists this node's past succeeded runs newest-first; clicking one
 *  pins it via onSelect so the pinned run is BOTH the displayed output and
 *  the input downstream runs bind (server resolves the pin, fail-closed).
 *  Thumbs carry stable version overlays (v1 = oldest); clicking the newest
 *  thumb clears the pin back to following latest. Rendered only when the node
 *  has 2+ outputs or an active pin. */
export function HistoryStrip({ nodeId, context, selectedRunId, latestRunId, latestRunStatus, selectedOutputRun, disabled, onSelect }: {
  nodeId: string;
  /** modelPickerContext carries [userId, workflowId, epoch]; workflowId is parsed out here. */
  context?: string;
  selectedRunId?: string;
  latestRunId?: string | null;
  latestRunStatus?: string | null;
  selectedOutputRun?: Run | null;
  disabled?: boolean;
  onSelect: (run: Run | null) => void;
}) {
  const { t } = useTranslation();
  const workflowId = useMemo(() => {
    try { const v = JSON.parse(context ?? ""); return Array.isArray(v) && typeof v[1] === "string" ? (v[1] as string) : null; } catch { return null; }
  }, [context]);
  const [runs, setRuns] = useState<Run[] | null>(null);
  useEffect(() => {
    if (!workflowId) return;
    let live = true;
    // A failed refetch (e.g. transient API restart) must NOT blank the strip:
    // keep the last known runs (user 2026-11-08: versions vanish while generating).
    studio.nodeRuns(workflowId, nodeId).then((r) => { if (live) setRuns(r.runs); }, () => { if (live) setRuns((prev) => prev ?? []); });
    return () => { live = false; };
  }, [workflowId, nodeId, latestRunId, latestRunStatus]);
  if (!runs) return null;
  const historyRuns = selectedRunId && selectedOutputRun?.id === selectedRunId && !runs.some(r => r.id === selectedRunId)
    ? [...runs, selectedOutputRun].sort((a,b) => b.createdAt.localeCompare(a.createdAt)) : runs;
  const items = historyRuns.filter((r) => r.status === "succeeded" && ((r.output?.assets?.length ?? 0) > 0 || !!r.output?.text));
  if (items.length < 2 && !selectedRunId) return null;
  const effective = selectedRunId ?? items[0]?.id ?? null;
  const visibleItems = items.slice(0, 12);
  const selectedItem = items.find(r => r.id === selectedRunId);
  if (selectedItem && !visibleItems.some(r => r.id === selectedItem.id)) visibleItems[visibleItems.length - 1] = selectedItem;
  return (
    <div className="anode-history nodrag nopan nowheel" role="listbox" aria-label={t("生成履歴")}>
      {visibleItems.map((run) => {
        const i = items.findIndex(r => r.id === run.id);
        const asset = run.output?.assets?.[0];
        const sel = run.id === effective;
        const ver = run.version ?? (run.id === selectedRunId && !runs.some(r => r.id === run.id) ? null : items.length - i);
        return (
          <button type="button" role="option" aria-selected={sel} key={run.id} disabled={disabled}
            className={`anode-history-item${sel ? " selected" : ""}${run.stale ? " stale" : ""}`}
            title={`${ver === null ? t("選択中の履歴") : `v${ver}`} · ${new Date(run.createdAt).toLocaleString()}${run.stale ? ` · ${t("以前の生成結果")}` : ""}`}
            onClick={(e) => { e.stopPropagation(); if (!sel) onSelect(i === 0 ? null : run); }}>
            {asset?.kind === "image" ? <img src={asset.url} alt="" loading="lazy" />
              : asset?.kind === "video" ? <video src={asset.url} muted preload="metadata" aria-hidden="true" />
              : asset?.kind === "audio" ? <AudioLines size={12} aria-hidden="true" />
              : null}
            <span className={`anode-history-ver${asset ? "" : " text-only"}`} aria-hidden="true">{ver === null ? t("選択中") : `v${ver}`}</span>
          </button>
        );
      })}
    </div>
  );
}
