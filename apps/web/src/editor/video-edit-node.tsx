// video-edit-node.tsx - compact in-canvas body for the video_edit node.
//
// House idiom (nodes.tsx): kind-conditional body inside StudioNode, like
// ImageDiffPanel - rendered from the `data.kind === "video_edit"` branch and
// excluded from NodeConfigStrip (integration patch in VIDEO-EDIT-UI-PACKET.md).
//
// The card is a REAL editing surface for the three compact-scope operations
// (HIS v12 scope ruling: the compact node must actually add/order/trim, not
// defer everything to the maximized editor):
//   - ADD: wired intake sources not yet on the timeline append as clips
//     (media.add_asset + clip.insert, same ops as MCP).
//   - ORDER: a selected clip swaps with its neighbour (clip.move pair).
//   - TRIM: a selected clip's end extends/shrinks in 0.5s steps, bounded by
//     the source media (clip.update patch on duration + trimEnd).
// Everything else (transitions, adjustments, text, export, ...) lives in the
// maximized editor overlay (VideoEditEditor).
//
// All edits go through vedEntity.applyOps - the SAME entity routes and the
// SAME canonical 48-op reducer as MCP (app/video-edit.ts), with the entity
// version as the optimistic-concurrency fence. A version conflict refetches
// and tells the user; it never silently overwrites.
//
// Author packet for HIS integration (2026-11-15). Not compiled against the
// canonical tree.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Maximize2, Film, AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import type { VedEditOp, VedProjectEnvelope } from "opencut-core/platform/persistence-client.js";
import { VedVersionConflictError } from "opencut-core/platform/persistence-client.js";
import { TICKS_PER_SECOND } from "opencut-core/wasm/index.js";
import { buildConnectedAppendOps } from "opencut-core/platform/connected-media-append.js";
import { VideoEditEditor, isVedEditorSessionOpen, subscribeVedEditorSession } from "./video-edit-editor.js";
import { loadVedIntakeSources, loadVedIntakeSnapshot } from "./video-edit-entity.js";
import type { VedIntakeSource } from "./video-edit-intake.js";
import { resolveConnectedDurations } from "./video-edit-intake.js";
import { vedApiBase, vedEntity, vedFetchFn, vedProjectKey, type VedProjectRef } from "./video-edit-entity.js";
import {
  getVedRenderJob,
  resumeVedRender,
  cancelVedRender,
  retryVedRenderPublish,
  subscribeVedRenderJob,
  vedRenderJobKey,
  type VedRenderHooks,
  type VedRenderJob,
} from "./video-edit-render.js";
import type { VedNodeRun } from "opencut-core/platform/persistence-client.js";
import "./video-edit-node.css";

type ElementLike = {
  id: string;
  type?: string;
  name?: string;
  startTime: number;
  duration: number;
  trimStart?: number;
  trimEnd?: number;
  sourceDuration?: number;
  mediaId?: string;
};

type TrackLike = { id: string; type: string; name?: string; elements: ElementLike[] };

type DocLike = {
  scenes?: Array<{
    id: string;
    isMain?: boolean;
    tracks?: { main?: TrackLike; overlay?: TrackLike[]; audio?: TrackLike[] };
  }>;
  mediaAssets?: Array<{ id?: string; assetId?: string }>;
};

const TRACK_COLORS: Record<string, string> = {
  video: "var(--ved-track-video, var(--ed-ink, var(--ink)))",
  audio: "var(--ved-track-audio, var(--ed-ink, var(--ink)))",
  text: "var(--ved-track-text, var(--ed-ink, var(--ink)))",
  graphic: "var(--ved-track-graphic, var(--ed-ink, var(--ink)))",
  effect: "var(--ved-track-effect, var(--ed-ink, var(--ink)))",
};

const TRACK_LABELS: Record<string, string> = {
  video: "動画",
  image: "画像",
  audio: "音声",
  text: "テキスト",
  graphic: "図形",
  effect: "エフェクト",
};

/** Trim step for the compact card: half a second in MediaTime ticks. */
const TRIM_STEP_TICKS = TICKS_PER_SECOND / 2;

function tracksOf(doc: DocLike | null): TrackLike[] {
  const scene = doc?.scenes?.find((s) => s.isMain) ?? doc?.scenes?.[0];
  if (!scene?.tracks) return [];
  const list: TrackLike[] = [];
  if (scene.tracks.main) list.push(scene.tracks.main);
  for (const t of scene.tracks.overlay ?? []) list.push(t);
  for (const t of scene.tracks.audio ?? []) list.push(t);
  return list;
}

function compactTime(ticks: number): string {
  const seconds = Math.max(0, ticks / TICKS_PER_SECOND);
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
}

type ApplyOps = (ops: VedEditOp[]) => Promise<void>;

/** Compact timeline with real add/order/trim: proportional clip blocks per
 *  track row; clicking a clip selects it and exposes the order/trim tools. */
function CompactTimeline({
  document: doc,
  disabled,
  applyOps,
}: {
  document: unknown;
  disabled: boolean;
  applyOps: ApplyOps;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<{ trackId: string; elementId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const tracks = useMemo(() => tracksOf(doc as DocLike | null), [doc]);
  const total = useMemo(() => {
    let end = 0;
    for (const track of tracks)
      for (const el of track.elements) {
        if (typeof el.startTime === "number" && typeof el.duration === "number")
          end = Math.max(end, el.startTime + el.duration);
      }
    return end;
  }, [tracks]);

  const selectedElement = useMemo(() => {
    if (!selected) return null;
    const track = tracks.find((tr) => tr.id === selected.trackId);
    const element = track?.elements.find((el) => el.id === selected.elementId);
    return track && element ? { track, element } : null;
  }, [selected, tracks]);

  const run = useCallback(
    (ops: VedEditOp[]) => {
      if (busy || ops.length === 0) return;
      setBusy(true);
      void applyOps(ops).finally(() => setBusy(false));
    },
    [busy, applyOps],
  );

  /** ORDER: swap the selected clip with its neighbour on the same track.
   *  Both moves ride in ONE applyOps call so the entity version moves once
   *  and the pair is atomic against other editors. */
  const moveSelected = (dir: -1 | 1) => {
    if (!selectedElement) return;
    const { track, element } = selectedElement;
    const sorted = [...track.elements].sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
    const i = sorted.findIndex((el) => el.id === element.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= sorted.length) return;
    const other = sorted[j];
    const anchor = Math.min(element.startTime, other.startTime);
    const first = dir === 1 ? other : element;
    const second = dir === 1 ? element : other;
    run([
      {
        op: "clip.move",
        trackId: track.id,
        elementId: other.id,
        startTime: first === other ? anchor : anchor + first.duration,
      },
      {
        op: "clip.move",
        trackId: track.id,
        elementId: element.id,
        startTime: second === element ? anchor + first.duration : anchor,
      },
    ]);
  };

  /** TRIM the clip's end by one step. dir=-1 shrinks (trimEnd grows),
   *  dir=+1 extends while source handles remain (images extend freely). */
  const trimSelected = (dir: -1 | 1) => {
    if (!selectedElement) return;
    const { track, element } = selectedElement;
    const trimEnd = typeof element.trimEnd === "number" ? element.trimEnd : 0;
    if (dir === -1) {
      if (element.duration <= TRIM_STEP_TICKS) return;
      run([
        {
          op: "clip.update",
          trackId: track.id,
          elementId: element.id,
          patch: { duration: element.duration - TRIM_STEP_TICKS, trimEnd: trimEnd + TRIM_STEP_TICKS },
        },
      ]);
      return;
    }

    const available = trimEnd > 0 ? trimEnd : element.type === "image" ? TRIM_STEP_TICKS : 0;
    const amount = Math.min(TRIM_STEP_TICKS, available);
    if (amount <= 0) return;
    run([
      {
        op: "clip.update",
        trackId: track.id,
        elementId: element.id,
        patch: { duration: element.duration + amount, trimEnd: Math.max(0, trimEnd - amount) },
      },
    ]);
  };

  if (!doc)
    return (
      <p className="ved-compact-empty" role="status">
        {t("読み込み中…")}
      </p>
    );
  if (!tracks.length || total <= 0) {
    return (
      <div className="ved-compact-empty">
        <p>{t("タイムラインは空です")}</p>
        <p>{t("メディアを接続すると、タイムラインの末尾に自動で追加されます。")}</p>
      </div>
    );
  }

  const sortedSelection = selectedElement
    ? [...selectedElement.track.elements].sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id))
    : [];
  const selectionIndex = sortedSelection.findIndex((el) => el.id === selectedElement?.element.id);
  const locked = disabled || busy;
  const selectedClip = selectedElement?.element;
  return (
    <div className="ved-compact-timeline" aria-label={t("タイムライン概要")}>
      <div className="ved-compact-summary">
        <span>{t("タイムライン概要")}</span>
        <span>{compactTime(total)}</span>
      </div>
      <div className="ved-compact-ruler" aria-hidden="true">
        <span>0:00.0</span>
        <span>{compactTime(total / 2)}</span>
        <span>{compactTime(total)}</span>
      </div>
      {tracks
        .filter((track) => track.elements.length > 0)
        .map((track) => (
          <div className="ved-compact-row" key={track.id}>
            <div className="ved-compact-trackname">
              {t(TRACK_LABELS[track.type] ?? track.type)} ·{" "}
              {(track.name === "Main Track" ? t("メイン") : track.name) ?? t(TRACK_LABELS[track.type] ?? track.type)}
            </div>
            <div className="ved-compact-track">
              {track.elements.map((el) => {
                const isSelected = selected?.elementId === el.id && selected.trackId === track.id;
                return (
                  <button
                    type="button"
                    key={el.id}
                    className={`ved-compact-clip${isSelected ? " selected" : ""}`}
                    disabled={locked}
                    style={{
                      left: `${(el.startTime / total) * 100}%`,
                      width: `${Math.max(0.5, (el.duration / total) * 100)}%`,
                      background: TRACK_COLORS[track.type] ?? TRACK_COLORS.effect,
                    }}
                    title={`${el.name ?? t(TRACK_LABELS[el.type ?? track.type] ?? el.type ?? track.type)} · ${compactTime(el.startTime)} - ${compactTime(el.startTime + el.duration)}`}
                    aria-label={`${el.name ?? t(TRACK_LABELS[el.type ?? track.type] ?? el.type ?? track.type)} · ${compactTime(el.startTime)} - ${compactTime(el.startTime + el.duration)}`}
                    aria-pressed={isSelected}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected(isSelected ? null : { trackId: track.id, elementId: el.id });
                    }}
                  >
                    <span>{el.name ?? t(TRACK_LABELS[el.type ?? track.type] ?? el.type ?? track.type)}</span>
                  </button>
                );
              })}
            </div>
            <div className="ved-compact-cliplist">
              {[...track.elements]
                .sort((a, b) => a.startTime - b.startTime)
                .map((el) => (
                  <button
                    type="button"
                    key={el.id}
                    disabled={locked}
                    aria-pressed={selected?.elementId === el.id && selected.trackId === track.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected({ trackId: track.id, elementId: el.id });
                    }}
                  >
                    <span>{el.name ?? t(TRACK_LABELS[el.type ?? track.type] ?? el.type ?? track.type)}</span>
                    <time>
                      {compactTime(el.startTime)} - {compactTime(el.startTime + el.duration)}
                    </time>
                  </button>
                ))}
            </div>
          </div>
        ))}
      {selectedClip ? (
        <div className="ved-compact-selection">
          <p>
            {selectedClip.name ?? t(TRACK_LABELS[selectedClip.type ?? "video"] ?? selectedClip.type ?? "video")} ·{" "}
            {compactTime(selectedClip.duration)}
          </p>
          <div className="ved-compact-tools">
            <button
              type="button"
              disabled={locked || selectionIndex <= 0}
              onClick={() => moveSelected(-1)}
              title={t("前のクリップと入れ替え")}
              aria-label={t("前のクリップと入れ替え")}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              {t("前に移動")}
            </button>
            <button
              type="button"
              disabled={locked || selectionIndex >= sortedSelection.length - 1}
              onClick={() => moveSelected(1)}
              title={t("次のクリップと入れ替え")}
              aria-label={t("次のクリップと入れ替え")}
            >
              {t("後ろに移動")}
              <ChevronRight size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={locked || selectedClip.duration <= TRIM_STEP_TICKS}
              onClick={() => trimSelected(-1)}
              title={t("末尾を0.5秒詰める")}
              aria-label={t("末尾を0.5秒詰める")}
            >
              {t("末尾 −0.5秒")}
            </button>
            <button
              type="button"
              disabled={
                locked || (!(selectedClip.trimEnd && selectedClip.trimEnd > 0) && selectedClip.type !== "image")
              }
              onClick={() => trimSelected(1)}
              title={t("末尾を0.5秒伸ばす")}
              aria-label={t("末尾を0.5秒伸ばす")}
            >
              {t("末尾 +0.5秒")}
            </button>
            <button type="button" disabled={busy} onClick={() => setSelected(null)} aria-label={t("選択を解除")}>
              {t("選択を解除")}
            </button>
          </div>
        </div>
      ) : (
        <p className="ved-compact-hint">{t("クリップを選択して順序と長さを編集")}</p>
      )}
    </div>
  );
}

const connectedAppendQueues = new Map<string, Promise<unknown>>();
let connectedEditorOpening: string | null = null;

export const VideoEditNodePanel = memo(function VideoEditNodePanel({
  reference,
  disabled,
  onPublishRun,
  context,
  graphSaved = false,
  inputRevision = "",
}: {
  reference: VedProjectRef;
  disabled: boolean;
  /** Canonical publish hook (nodes.tsx wires nodeCallbacks.onAnnotatedRun
   *  with this node's id + context): puts a finished render's run on the
   *  node card's shown output (HIS v13 area 5). The LATEST prop is always
   *  invoked through a ref so publication reads current context. */
  onPublishRun?: (run: unknown, contextOverride?: string) => Promise<boolean>;
  /** Live modelPickerContext for the publication identity fence. */
  context?: string;
  graphSaved?: boolean;
  inputRevision?: string;
}) {
  const { t } = useTranslation();
  const [envelope, setEnvelope] = useState<VedProjectEnvelope | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  // Intake sources for the editor session (HIS v7 blocker 6): derived from
  // the live graph + uploadAssets when the editor OPENS, never defaulted [].
  const [intakeSources, setIntakeSources] = useState<VedIntakeSource[] | null>(null);
  const [appendBusy, setAppendBusy] = useState(false);
  const [appendRetry, setAppendRetry] = useState(0);
  const key = vedProjectKey(reference);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    vedEntity.load(reference).then(
      (env) => {
        if (alive) setEnvelope(env);
      },
      (e) => {
        if (alive) setLoadError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Compact edits ride the SAME entity ops route as MCP: version-fenced,
   *  reduced server-side. A conflict refetches instead of overwriting. */
  const applyOps = useCallback(
    async (ops: VedEditOp[]) => {
      if (!envelope) return;
      try {
        const next = await vedEntity.applyOps(
          reference,
          ops,
          envelope.version,
          undefined,
          undefined,
          envelope.historyHead,
        );
        setEnvelope(next);
        setLoadError(null);
      } catch (e) {
        if (e instanceof VedVersionConflictError) {
          vedEntity.load(reference).then(setEnvelope, () => undefined);
          setLoadError(t("他の場所で編集が行われました。最新の状態を読み込み直しました。"));
        } else {
          setLoadError(e instanceof Error ? e.message : String(e));
        }
      }
    },
    [envelope, reference, t],
  );

  // Per-entity serialization plus an input/admission fence. No entity write
  // occurs behind the maximized editor's unsaved adapter. Connection graph
  // must be ACKNOWLEDGED saved, not merely locally drawn on the canvas.
  const live = useRef({ key, inputRevision, graphSaved, disabled, editorOpen, mounted: true });
  live.current = { key, inputRevision, graphSaved, disabled, editorOpen, mounted: true };
  useEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      if (connectedEditorOpening === key) connectedEditorOpening = null;
    };
  }, [key]);
  const syncConnected = useCallback(async () => {
    const stamp = inputRevision;
    const alive = () =>
      live.current.mounted &&
      live.current.key === key &&
      live.current.inputRevision === stamp &&
      live.current.graphSaved &&
      !live.current.disabled &&
      !live.current.editorOpen &&
      connectedEditorOpening === null;
    const previous = connectedAppendQueues.get(key) ?? Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(async () => {
        if (!alive() || isVedEditorSessionOpen()) return;
        setAppendBusy(true);
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            const [snapshot, current] = await Promise.all([
              loadVedIntakeSnapshot(reference),
              vedEntity.load(reference),
            ]);
            if (!alive() || isVedEditorSessionOpen()) return;
            const history = (current.document as { autoAppendedAssetIds?: string[] }).autoAppendedAssetIds ?? [];
            const connected = snapshot.sources.filter(
              (source) => source.connected && !history.includes(source.assetId),
            );
            const sources = await resolveConnectedDurations(connected, alive);
            if (!alive() || isVedEditorSessionOpen()) return;
            const ops = buildConnectedAppendOps(current.document, sources);
            if (!ops.length) {
              setEnvelope(current);
              setLoadError(null);
              return;
            }

            try {
              const next = await vedEntity.applyOps(
                reference,
                ops,
                current.version,
                snapshot.workflowVersion,
                sources.map((source) => {
                  if (!source.appendSelection) throw new Error("Connected source identity is unavailable");
                  return source.appendSelection;
                }),
                current.historyHead,
              );
              if (alive()) {
                setEnvelope(next);
                setLoadError(null);
              }

              return;
            } catch (error) {
              if (attempt === 0 && error instanceof VedVersionConflictError) continue;
              throw error;
            }
          }
        } finally {
          if (live.current.key === key && live.current.mounted) setAppendBusy(false);
        }
      });
    connectedAppendQueues.set(key, work);
    try {
      await work;
    } finally {
      if (connectedAppendQueues.get(key) === work) connectedAppendQueues.delete(key);
    }
  }, [key, inputRevision, graphSaved, disabled, editorOpen]);
  useEffect(() => {
    if (!graphSaved || disabled || editorOpen) return;
    void syncConnected().catch((error) => {
      if (live.current.mounted && live.current.key === key)
        setLoadError(error instanceof Error ? error.message : String(error));
    });
  }, [syncConnected, appendRetry]);
  useEffect(() => subscribeVedEditorSession(() => setAppendRetry((n) => n + 1)), []);
  const openEditor = async () => {
    if (!graphSaved || disabled) return;
    let opened = false;
    const openingRevision = inputRevision;
    try {
      await syncConnected();
      if (connectedEditorOpening !== null || isVedEditorSessionOpen()) return;
      connectedEditorOpening = key;
      // Drain other nodes too before exposing the singleton editor adapter.
      await Promise.allSettled([...connectedAppendQueues.values()]);
      if (
        !live.current.mounted ||
        live.current.key !== key ||
        live.current.inputRevision !== openingRevision ||
        !live.current.graphSaved ||
        live.current.disabled ||
        live.current.editorOpen
      )
        return;
      setIntakeSources(await loadVedIntakeSources(reference));
      if (
        !live.current.mounted ||
        live.current.key !== key ||
        live.current.inputRevision !== openingRevision ||
        !live.current.graphSaved ||
        live.current.disabled ||
        live.current.editorOpen
      )
        return;
      setLoadError(null);
      opened = true;
      setEditorOpen(true);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!opened && connectedEditorOpening === key) connectedEditorOpening = null;
    }
  };

  // While the editor overlay is open the card keeps showing the last loaded
  // document; on close it refetches (editor saves through the same entity).
  const closeEditor = () => {
    if (connectedEditorOpening === key) connectedEditorOpening = null;
    setEditorOpen(false);
    vedEntity.load(reference).then(setEnvelope, () => undefined);
  };

  // Node-owned render lifecycle (HIS v14 area 3 + arch C): hooks read the
  // LATEST context/publish props through refs - publication never compares
  // against closure-captured copies. The job record itself lives in the
  // module-level store keyed by this node, surviving overlay close/reopen.
  const contextRef = useRef(context);
  contextRef.current = context;
  const publishRef = useRef(onPublishRun);
  publishRef.current = onPublishRun;
  const fetchRuns = useCallback(async (): Promise<VedNodeRun[]> => {
    try {
      return (await vedEntity.nodeRuns(reference)).runs;
    } catch {
      return [];
    }
  }, [reference]);
  const jobKey = vedRenderJobKey(reference);
  const renderHooks = useMemo<VedRenderHooks>(
    () => ({
      getCurrentContext: () => contextRef.current ?? "",
      getCurrentVersion: async () => {
        try {
          return (await vedEntity.load(reference)).version;
        } catch {
          return null;
        }
      },
      runVisible: async (runId) => (await fetchRuns()).some((run) => run.id === runId),
      publishRun: async (runId) => {
        const run = (await fetchRuns()).find((candidate) => candidate.id === runId);
        if (!run || !publishRef.current) return false;
        // Mutation-time fence (HIS v15): the selection save must be fenced
        // against the QUEUE-TIME identity, not the latest render prop - a
        // context that moved during runVisible/publishRun makes the
        // canonical annGuard REFUSE at mutation time, so no stale
        // selection can commit (post-hoc checks cannot un-commit one).
        return publishRef.current(run, getVedRenderJob(jobKey)?.queueContext);
      },
    }),
    [reference, fetchRuns, jobKey],
  );
  const [renderJob, setRenderJob] = useState<VedRenderJob | null>(null);
  useEffect(() => subscribeVedRenderJob(jobKey, (job) => setRenderJob(job.jobId ? job : null)), [jobKey]);

  return (
    <div className="ved-compact nodrag">
      <div className="ved-compact-head">
        <div className="ved-compact-heading">
          <Film size={12} aria-hidden="true" />
          <span className="ved-compact-title">{t("動画編集")}</span>
        </div>
        <button
          type="button"
          className="btn btn-sm ved-compact-open"
          disabled={disabled || appendBusy || !graphSaved}
          onClick={(e) => {
            e.stopPropagation();
            void openEditor();
          }}
        >
          <Maximize2 size={12} aria-hidden="true" />
          {t("エディターを開く")}
        </button>
      </div>
      {appendBusy && (
        <p className="ved-compact-hint" role="status">
          {t("接続メディアを追加中…")}
        </p>
      )}
      {loadError ? (
        <div className="err-line" role="alert">
          <AlertTriangle size={12} aria-hidden="true" /> {loadError}
          <button
            type="button"
            className="btn btn-sm"
            disabled={appendBusy || !graphSaved || disabled}
            onClick={() => setAppendRetry((n) => n + 1)}
          >
            {t("再試行")}
          </button>
        </div>
      ) : (
        <CompactTimeline document={envelope?.document ?? null} disabled={disabled} applyOps={applyOps} />
      )}
      {renderJob && (
        <div className="ved-render-status nodrag" role="status">
          {(renderJob.status === "queued" || renderJob.status === "running") && (
            <>
              <span className="muted">{t("サーバーレンダリング中…")}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  void cancelVedRender(reference);
                }}
              >
                {t("キャンセル")}
              </button>
            </>
          )}
          {renderJob.status === "cancel_requested" && <span className="muted">{t("キャンセルを要求しました…")}</span>}
          {renderJob.status === "succeeded_published" && (
            <span className="muted">{t("レンダリングをノード出力に公開しました")}</span>
          )}
          {renderJob.status === "completed_not_selected" && (
            <span className="muted">
              {t("レンダリングは完了しました（履歴に保存。編集が進んだため出力は切り替えていません）")}
            </span>
          )}
          {renderJob.status === "publish_failed" && (
            <>
              <span className="err-line">{t("レンダリングは完了しましたが出力への公開に失敗しました")}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  void retryVedRenderPublish(jobKey, renderHooks);
                }}
              >
                {t("公開を再試行")}
              </button>
            </>
          )}
          {renderJob.status === "poll_unreachable" && (
            <span className="muted">
              {t("レンダリング状態を確認できません。完了すれば履歴に表示されます")}
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  resumeVedRender(reference, renderHooks);
                }}
              >
                {t("状態を再確認")}
              </button>
            </span>
          )}
          {(renderJob.status === "failed" || renderJob.status === "canceled") && (
            <span className="err-line">{renderJob.error ?? t("レンダリングに失敗しました。")}</span>
          )}
        </div>
      )}
      {editorOpen &&
        intakeSources !== null &&
        createPortal(
          <VideoEditEditor
            reference={reference}
            fetchFn={vedFetchFn}
            apiBase={vedApiBase}
            intakeSources={intakeSources}
            onClose={closeEditor}
            renderHooks={onPublishRun ? renderHooks : undefined}
          />,
          document.body,
        )}
    </div>
  );
});
