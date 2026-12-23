import { runTypedResults } from "./retained-output";
import { isPermanentlyRejectedMedia } from "./media-rejection";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { runFailureCopy } from "./run-failure-copy";
import { AudioLines, FileText } from "lucide-react";
import { studio, type Run } from "../api";
import { historySeenKey, useHistorySeen, initializeHistorySeen } from "./history-seen";
import "./media-loading.css";
import { mergeHistoryRun } from "./history-records";

// Low-priority history frame loads run one at a time, only after the
// selected preview is usable. No thumbnail readiness blocks main playback.
const thumbnailWaiters: Array<() => void> = [];
let thumbnailInFlight = false;

function acquireThumbnail(start: () => void) {
  let released = false,
    started = false;
  const launch = () => {
    if (released) {
      pump();
      return;
    }

    started = true;
    thumbnailInFlight = true;
    start();
  };
  const pump = () => {
    if (thumbnailInFlight) return;
    const next = thumbnailWaiters.shift();
    if (next) next();
  };
  thumbnailWaiters.push(launch);
  pump();
  return () => {
    if (released) return;
    released = true;
    if (started) thumbnailInFlight = false;
    else {
      const i = thumbnailWaiters.indexOf(launch);
      if (i >= 0) thumbnailWaiters.splice(i, 1);
    }

    pump();
  };
}

function HistoryThumbnail({
  asset,
  allowVideoLoad,
}: {
  allowVideoLoad: boolean;
  asset: NonNullable<NonNullable<Run["output"]>["assets"]>[number];
}) {
  const { t } = useTranslation();
  const identity = JSON.stringify([asset.id, asset.kind]);
  const [clock, setClock] = useState(0);
  const thumb = useRef<HTMLVideoElement>(null);
  const releaseLoad = useRef<(() => void) | null>(null);
  const [videoEnabled, setVideoEnabled] = useState(false);
  // Permission is monotonic for this mounted asset. Selecting another main
  // result must not detach/reload already-started history video sources.
  const [videoPermission, setVideoPermission] = useState(allowVideoLoad);
  useEffect(() => {
    if (allowVideoLoad) setVideoPermission(true);
  }, [allowVideoLoad]);
  const [shown, setShown] = useState<{
    identity: string;
    url: string;
    expiresAt?: string | null;
    status: "ready" | "failed";
  } | null>(null);
  const usable = (until?: string | null) =>
    !until || (Number.isFinite(Date.parse(until)) && Date.parse(until) > Date.now());
  // A refreshed signature is not a different thumbnail. Keep successfully
  // rendered same-asset pixels; fresh DTO/config/binding remains untouched.
  const retain =
    shown?.identity === identity && shown.status === "ready" && usable(shown.expiresAt) && usable(asset.expiresAt);
  const url = retain ? shown.url : asset.url;
  const status = retain ? "ready" : shown?.identity === identity && shown.url === url ? shown.status : "loading";
  useEffect(() => {
    if (asset.kind !== "video" || !videoPermission) return;
    let live = true;
    const timer = setTimeout(() => {
      releaseLoad.current = acquireThumbnail(() => {
        if (live) {
          setVideoEnabled(true);
          setTimeout(() => {
            if (live) {
              releaseLoad.current?.();
              releaseLoad.current = null;
            }
          }, 12000);
        }
      });
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
      releaseLoad.current?.();
      releaseLoad.current = null;
    };
  }, [identity, url, asset.kind, videoPermission]);
  const current = useRef({ identity, url });
  current.current = { identity, url };
  useEffect(() => {
    const times = [asset.expiresAt, shown?.expiresAt].filter(
      (x): x is string => !!x && Number.isFinite(Date.parse(x)) && Date.parse(x) > Date.now(),
    );
    if (!times.length) return;
    const timer = setTimeout(
      () => setClock((n) => n + 1),
      Math.min(2147483647, Math.max(1, Math.min(...times.map(Date.parse)) - Date.now() + 1)),
    );
    return () => clearTimeout(timer);
  }, [asset.expiresAt, shown?.expiresAt, clock]);
  const valid = usable(asset.expiresAt);
  const settle = (status: "ready" | "failed") => {
    if (asset.kind === "video") {
      if (thumb.current) {
        thumb.current.preload = "none";
        thumb.current.pause();
      }

      releaseLoad.current?.();
      releaseLoad.current = null;
    }

    if (current.current.identity === identity && current.current.url === url)
      setShown({ identity, url, expiresAt: retain ? shown.expiresAt : asset.expiresAt, status });
  };
  if (!valid)
    return (
      <span className="anode-history-thumb-error" title={t("読み込めませんでした")}>
        !
      </span>
    );
  const rejected = isPermanentlyRejectedMedia(asset);
  return (
    <>
      {rejected ? (
        <FileText size={16} aria-hidden="true" />
      ) : asset.kind === "image" ? (
        <img
          key={identity + url}
          src={url}
          alt=""
          loading="lazy"
          onLoad={() => settle("ready")}
          onError={() => settle("failed")}
        />
      ) : asset.kind === "video" ? (
        <video
          ref={thumb}
          key={identity + url}
          src={videoEnabled ? url : undefined}
          muted
          playsInline
          preload="metadata"
          aria-hidden="true"
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (el.currentTime === 0 && Number.isFinite(el.duration) && el.duration > 0.01) {
              try {
                el.currentTime = Math.min(0.001, el.duration / 2);
              } catch {}
            }
          }}
          onLoadedData={() => settle("ready")}
          onCanPlay={(e) => {
            if (e.currentTarget.readyState >= 2) settle("ready");
          }}
          onSeeked={(e) => {
            if (e.currentTarget.readyState >= 2) settle("ready");
          }}
          onError={() => settle("failed")}
        />
      ) : asset.kind === "audio" ? (
        <AudioLines size={16} aria-hidden="true" />
      ) : (
        <FileText size={16} aria-hidden="true" />
      )}
      {!rejected &&
        (asset.kind === "image" || asset.kind === "video") &&
        status === "loading" &&
        (asset.kind !== "video" || videoEnabled) && (
          <span className="anode-history-spinner" role="status" aria-label={t("読み込み中…")} />
        )}
      {status === "failed" && (
        <span className="anode-history-thumb-error" title={t("読み込めませんでした")}>
          !
        </span>
      )}
    </>
  );
}

/** HIS: selectable generation-history strip rendered between the node label
 *  and its media area (ElevenLabs-style previous generations on top of the
 *  node). Lists this node's past succeeded runs newest-first; clicking one
 *  pins it via onSelect so the pinned run is BOTH the displayed output and
 *  the input downstream runs bind (server resolves the pin, fail-closed).
 *  Thumbs carry stable version overlays (v1 = oldest); clicking the newest
 *  thumb clears the pin back to following latest. Rendered only when the node
 *  has 2+ outputs or an active pin.
 *  HST: every click also hands the clicked run to onSelect as configRun so the
 *  editor restores that generation's recorded prompt/model/settings into the
 *  node (same undoable commit as the pin change). Legacy runs without a
 *  recorded config keep pin-only behavior with a notice. */
export function HistoryStrip({
  nodeId,
  context,
  selectedRunId,
  latestRunId,
  latestRunStatus,
  selectedOutputRun,
  latestRun,
  disabled,
  thumbnailsReady = true,
  onSelect,
}: {
  nodeId: string;
  /** modelPickerContext carries [userId, workflowId, epoch]; workflowId is parsed out here. */
  context?: string;
  selectedRunId?: string;
  latestRunId?: string | null;
  latestRunStatus?: string | null;
  selectedOutputRun?: Run | null;
  latestRun?: Run | null;
  disabled?: boolean;
  thumbnailsReady?: boolean;
  onSelect: (run: Run | null, configRun: Run) => void;
}) {
  const { t } = useTranslation();
  const workflowId = useMemo(() => {
    try {
      const v = JSON.parse(context ?? "");
      return Array.isArray(v) && typeof v[1] === "string" ? (v[1] as string) : null;
    } catch {
      return null;
    }
  }, [context]);
  const seenKey = historySeenKey(context, nodeId);
  const seen = useHistorySeen(seenKey);
  const accepted = useRef<{ key: string; ids: Set<string> }>({
    key: JSON.stringify([context, nodeId]),
    ids: new Set(),
  });
  const scope = JSON.stringify([context, nodeId]);
  if (accepted.current.key !== scope) accepted.current = { key: scope, ids: new Set() };
  if (latestRun && (latestRun.status === "queued" || latestRun.status === "running"))
    accepted.current.ids.add(latestRun.id);
  const historyKey = JSON.stringify([context ?? null, nodeId]);
  const [record, setRecord] = useState<{ key: string; runs: Run[] | null }>({ key: historyKey, runs: null });
  const runs = record.key === historyKey ? record.runs : null;
  const setRuns = (update: Run[] | null | ((prior: Run[] | null) => Run[] | null)) => {
    setRecord((prior) => ({
      key: historyKey,
      runs: typeof update === "function" ? update(prior.key === historyKey ? prior.runs : null) : update,
    }));
  };
  useEffect(() => {
    if (!selectedOutputRun || selectedOutputRun.nodeId !== nodeId || selectedOutputRun.workflowId !== workflowId)
      return;
    setRuns((prev) => mergeHistoryRun(prev ?? [], selectedOutputRun));
  }, [historyKey, workflowId, nodeId, selectedOutputRun]);
  useEffect(() => {
    if (!workflowId) return;
    let live = true;
    // A failed refetch (e.g. transient API restart) must NOT blank the strip:
    // keep the last known runs (user 2026-11-08: versions vanish while generating).
    studio.nodeRuns(workflowId, nodeId).then(
      (r) => {
        if (live) {
          initializeHistorySeen(
            seenKey,
            r.runs.filter((run) => !accepted.current.ids.has(run.id)).map((run) => run.id),
          );
          setRuns(r.runs);
        }
      },
      () => {
        if (live) setRuns((prev) => prev ?? []);
      },
    );
    return () => {
      live = false;
    };
    // Picking a result is not a history mutation. Config currency is reconciled
    // by the editor; only actual run lifecycle changes invalidate this list.
  }, [historyKey, workflowId, nodeId, latestRunId, latestRunStatus]);
  const knownRuns = runs ?? [];
  const historyRuns =
    selectedRunId && selectedOutputRun?.id === selectedRunId && !knownRuns.some((r) => r.id === selectedRunId)
      ? [...knownRuns, selectedOutputRun].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      : knownRuns;
  const items = historyRuns.filter(
    (r) =>
      r.status === "succeeded" &&
      ((r.output?.assets?.length ?? 0) > 0 || !!r.output?.text || runTypedResults(r).length > 0),
  );
  const pending =
    latestRun &&
    latestRun.workflowId === workflowId &&
    latestRun.nodeId === nodeId &&
    (latestRun.status === "queued" || latestRun.status === "running")
      ? latestRun
      : null;
  const failed =
    latestRun &&
    latestRun.workflowId === workflowId &&
    latestRun.nodeId === nodeId &&
    (latestRun.status === "failed" || latestRun.status === "recovery_required")
      ? latestRun
      : null;
  const hasAcceptedItem = items.some((run) => accepted.current.ids.has(run.id));
  if (items.length < 2 && !selectedRunId && !pending && !failed && !hasAcceptedItem) return null;
  const effective = selectedRunId ?? items[0]?.id ?? null;
  const visibleItems = items.slice(0, 12);
  const selectedItem = items.find((r) => r.id === selectedRunId);
  if (selectedItem && !visibleItems.some((r) => r.id === selectedItem.id))
    visibleItems[visibleItems.length - 1] = selectedItem;
  return (
    <div className="anode-history nodrag nopan nowheel" role="listbox" aria-label={t("生成履歴")}>
      {pending && (
        <div
          className="anode-history-item anode-history-pending"
          role="status"
          aria-label={t(pending.status === "queued" ? "待機中" : "生成中")}
          key={pending.id}
        >
          {pending.status === "running" ? (
            <span className="anode-history-spinner" aria-hidden="true" />
          ) : (
            <span className="anode-history-queued" aria-hidden="true" />
          )}
        </div>
      )}
      {failed && (
        <div
          className="anode-history-item anode-history-pending"
          role="status"
          title={failed.error ? runFailureCopy(failed.error) : t("生成に失敗しました")}
          aria-label={t("生成に失敗しました")}
          key={failed.id}
        >
          !
        </div>
      )}
      {visibleItems.map((run) => {
        const i = items.findIndex((r) => r.id === run.id);
        const asset = run.output?.assets?.[0];
        const sel = run.id === effective;
        const fresh = seen.initialized && !seen.baseline.includes(run.id) && !seen.seen.includes(run.id);
        const ver = run.version ?? items.length - i;
        return (
          <button
            type="button"
            role="option"
            aria-selected={sel}
            key={run.id}
            disabled={disabled}
            className={`anode-history-item${sel ? " selected" : ""}${run.stale ? " stale" : ""}`}
            title={`${fresh ? t("未表示の結果") + " · " : ""}${ver === null ? t("選択中の履歴") : `v${ver}`} · ${new Date(run.createdAt).toLocaleString()}${run.stale ? ` · ${t("以前の生成結果")}` : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!sel) onSelect(i === 0 ? null : run, run);
            }}
          >
            {asset ? (
              <HistoryThumbnail
                key={JSON.stringify([historyKey, run.id, asset.id, asset.kind])}
                asset={asset}
                allowVideoLoad={thumbnailsReady}
              />
            ) : null}
            {fresh && <span className="anode-history-new" aria-label={t("未表示の結果")} />}
            <span className={`anode-history-ver${asset ? "" : " text-only"}`} aria-hidden="true">
              {ver === null ? t("選択中") : `v${ver}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}
