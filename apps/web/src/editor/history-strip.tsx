import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines } from "lucide-react";
import { studio, type Run } from "../api";

/** HIS: selectable generation-history strip rendered between the node label
 *  and its media area (ElevenLabs-style previous generations on top of the
 *  node). Lists this node's past succeeded runs newest-first; clicking one
 *  pins it via onSelect so the pinned run is BOTH the displayed output and
 *  the input downstream runs bind (server resolves the pin, fail-closed).
 *  While a pin is active a "最新" chip clears it back to the latest run.
 *  Rendered only when the node has 2+ outputs or an active pin. */
export function HistoryStrip({ nodeId, context, selectedRunId, latestRunId, disabled, onSelect }: {
  nodeId: string;
  /** modelPickerContext carries [userId, workflowId, epoch]; workflowId is parsed out here. */
  context?: string;
  selectedRunId?: string;
  latestRunId?: string | null;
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
    studio.nodeRuns(workflowId, nodeId).then((r) => { if (live) setRuns(r.runs); }, () => { if (live) setRuns([]); });
    return () => { live = false; };
  }, [workflowId, nodeId, latestRunId]);
  if (!runs) return null;
  const items = runs.filter((r) => r.status === "succeeded" && ((r.output?.assets?.length ?? 0) > 0 || !!r.output?.text));
  if (items.length < 2 && !selectedRunId) return null;
  const effective = selectedRunId ?? items[0]?.id ?? null;
  return (
    <div className="anode-history nodrag nopan nowheel" role="listbox" aria-label={t("生成履歴")}>
      {selectedRunId && (
        <button type="button" className="anode-history-latest" title={t("最新の結果に戻す")} aria-label={t("最新の結果に戻す")}
          onClick={(e) => { e.stopPropagation(); onSelect(null); }}>
          {t("最新")}
        </button>
      )}
      {items.slice(0, 12).map((run) => {
        const asset = run.output?.assets?.[0];
        const sel = run.id === effective;
        return (
          <button type="button" role="option" aria-selected={sel} key={run.id} disabled={disabled}
            className={`anode-history-item${sel ? " selected" : ""}${run.stale ? " stale" : ""}`}
            title={`${new Date(run.createdAt).toLocaleString()}${run.stale ? ` · ${t("以前の生成結果")}` : ""}`}
            onClick={(e) => { e.stopPropagation(); if (!sel) onSelect(run); }}>
            {asset?.kind === "image" ? <img src={asset.url} alt="" loading="lazy" />
              : asset?.kind === "video" ? <video src={asset.url} muted preload="metadata" aria-hidden="true" />
              : asset?.kind === "audio" ? <AudioLines size={12} aria-hidden="true" />
              : <span className="anode-history-text">{(run.output?.text ?? "").trim().slice(0, 24) || t("テキスト")}</span>}
          </button>
        );
      })}
    </div>
  );
}
