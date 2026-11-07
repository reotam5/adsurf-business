import "./generation-status-overlay.css";
import { useTranslation } from "react-i18next";

// Truthful queued/running media presentation for image/video generation nodes.
//
// Owns ONLY the overlay layer inside .anode-preview. The lead derives `status`
// from the actual persisted run status (data.run.status, including after
// reload - never only the local busyNodes set) and renders this conditionally
// from nodes.tsx.
//
// Native reference grounding (tutorial frames 110/170, provided by main):
// - Empty state: light diagonal soft stripes fill the media area.
// - Native frame170 blur is a START-FRAME input, not proven previous output.
//   This component instead uses a labelled own historical output when one exists.
// - Status is a small WHITE pill with dark text at the TOP-LEFT of the media
//   area. Native wording ("53% complete" / "Almost done...") is NOT copied:
//   no percent and no timing claim exists without real provider progress, so
//   the pill says exactly 待機中 (queued) / 生成中 (running).
// - The small bottom-left start-frame thumbnail in native 170 is a reference
//   input thumbnail and stays with the existing ReferenceInputs component;
//   this overlay never duplicates it and `outputURL` must be the node's own
//   previous output, never a reference input.
//
// Truth rules (do not relax):
// - Labels are exactly 待機中 / 生成中. No ETA, no percent, never "Almost
//   done" or any timing claim without real provider progress.
// - A previous output is kept visible, blurred as presentation only, and is
//   explicitly attributed 前の結果 so it can never be mistaken for the new
//   result. The asset URL itself is never cleared or replaced by this
//   component; freshness/stale handling stays with the existing run state.
// - The overlay is pointer-events:none: ports, kept-mounted media controls
//   and every run action stay reachable while it is shown.

export type GenerationStatus = "queued" | "running";
export type GenerationMediaKind = "image" | "video";

export type GenerationStatusOverlayProps = {
  /** Actual persisted run status. queued = accepted, not started; running = in progress. */
  status: GenerationStatus;
  /** Media kind of the node; drives the blurred backdrop type and accessible label. */
  kind: GenerationMediaKind;
  /** True when the node still holds a previous output that is being shown blurred. */
  hasPreviousOutput: boolean;
  /**
   * URL of the node's own previous output, when one exists. Used only to
   * render the blurred previous-result backdrop. Never a reference input,
   * never mutated, never treated as the new result. When omitted while
   * hasPreviousOutput is true, a backdrop-filter veil blurs the media the
   * parent kept mounted instead.
   */
  outputURL?: string;
  startFrameURL?: string;
};

const STATUS_LABEL: Record<GenerationStatus, string> = { queued: "待機中", running: "生成中" };
const KIND_LABEL: Record<GenerationMediaKind, string> = { image: "画像", video: "動画" };

export function GenerationStatusOverlay({ status, kind, hasPreviousOutput, outputURL, startFrameURL }: GenerationStatusOverlayProps) {
  const { t } = useTranslation();
  const showPrevMedia = hasPreviousOutput && !!outputURL;
  const showStartFrame = !showPrevMedia && kind === "video" && !!startFrameURL;
  return (
    <div
      className={`gso gso-${status}${hasPreviousOutput ? " gso-has-prev" : ""}${showPrevMedia||showStartFrame ? " gso-has-media" : ""}`}
      role="status"
      aria-label={`${t(KIND_LABEL[kind])}${t(STATUS_LABEL[status])}${hasPreviousOutput ? t("・前の結果を表示しています") : showStartFrame ? t("・開始フレームを表示しています") : ""}`}
    >
      {showStartFrame ? <img className="gso-prev-media" src={startFrameURL} alt="" aria-hidden="true" /> : null}
      {showPrevMedia && kind === "image" ? (
        <img className="gso-prev-media" src={outputURL} alt="" aria-hidden="true" />
      ) : null}
      {showPrevMedia && kind === "video" ? (
        // Paused first frame of the actual previous output, blurred. No
        // controls, not focusable, never autoplaying: it is a backdrop only.
        <video className="gso-prev-media" src={outputURL} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" />
      ) : null}
      {hasPreviousOutput && !showPrevMedia ? <div className="gso-prev-veil" aria-hidden="true" /> : null}
      <span className="gso-shimmer" aria-hidden="true" />
      <span className="gso-pill">
        <span className="gso-status-text">{t(STATUS_LABEL[status])}</span>

      </span>
      {hasPreviousOutput ? <span className="gso-prev-tag">{t("前の結果・{{status}}", { status: t(STATUS_LABEL[status]) })}</span> : null}
    </div>
  );
}
