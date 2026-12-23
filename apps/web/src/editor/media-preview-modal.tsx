import { useState } from "react";
import { MediaDownload } from "./media-download";
import { Download, Pencil, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { VeilDialog } from "./veil-dialog";
import { VideoPlayer } from "./video-player";
import { AudioPlayer } from "./audio-player";
import { ImageAnnotator, type AnnotateResult } from "./image-annotate";
import { rasterUrlFor, useRasterInfo } from "./raster-meaning";
import { ZoomableImage } from "./zoomable-image";
import "./image-annotate.css";
import "./media-preview-modal.css";

// PRV (todo-01M6Z02PXE3XT97GHTWBBCF86A; user phonemsg-01M6Z02G88SR596Y22N31R4KQW):
// large preview of the actual media behind a canvas node. Reuses the shared
// VeilDialog shell so Esc / veil-click dismiss, focus restore and Tab wrapping
// behave like every other canvas popup. Shows the real asset only - never a
// planned composition. Playback reuses the existing players, so their controls,
// error states and retry paths behave exactly as on the node.
//
// IPV (todo-01M71J8HN23VM274FQ641K28Y4; user phonemsg-01M71J8AMA7X2A12Y60N2TN7K4):
// clicking a node's image opens a near-full-page READ-ONLY preview first -
// natural zoom (wheel/pinch/double-click) and pan - instead of landing in the
// drawing canvas. The drawing tool is an explicit choice from the preview
// header, and it runs in the same near-full-page shell. The annotator's
// Cancel returns to the preview; its save flow (new version via the
// annotations route, parent swap, modal close) is unchanged. Video/audio keep
// their previous sizing and behavior.
export type MediaPreviewTarget = {
  kind: "image" | "video" | "audio";
  url: string;
  downloadUrl?: string | null;
  label?: string;
  annotate?: {
    workflowId: string;
    nodeId: string;
    sourceAssetId: string;
    expectedRunId?: string;
    isUpload: boolean;
    context?: string;
  };
};

export function MediaPreviewModal({
  target,
  onClose,
  onAnnotationSaved,
}: {
  target: MediaPreviewTarget;
  onClose: () => void;
  onAnnotationSaved?: (result: AnnotateResult) => void;
}) {
  const { t } = useTranslation();
  const label = target.label?.trim() || t("メディア");
  const [mode, setMode] = useState<"preview" | "confirm" | "annotate">("preview");
  // The annotator stays MOUNTED once opened (hidden, not unmounted, while the
  // preview shows): leaving the drawing tool for the preview and coming back
  // keeps every unsaved stroke. Only closing the whole dialog discards edits.
  const [annotateOpened, setAnnotateOpened] = useState(false);
  const isImage = target.kind === "image";
  const canAnnotate = isImage && !!target.annotate;
  const annotating = canAnnotate && mode === "annotate";
  // Animated/vector images are annotated on a server-made PNG still (worker
  // first frame / bounded raster), saved as a new PNG; the original stays.
  const rasterInfo = useRasterInfo(canAnnotate ? target.url : null);
  const annotateUrl = (rasterInfo ? rasterUrlFor(target.url, target.annotate?.workflowId) : null) ?? target.url;
  const enterAnnotate = () => {
    if (rasterInfo) {
      setMode("confirm");
      return;
    }

    setAnnotateOpened(true);
    setMode("annotate");
  };
  const confirmAnnotate = () => {
    setAnnotateOpened(true);
    setMode("annotate");
  };
  return (
    <VeilDialog
      label={annotating ? t("{{label}}に注釈", { label }) : t("{{label}}のプレビュー", { label })}
      onClose={onClose}
    >
      <div className={`media-preview-modal${isImage ? " mpm-full" : ""}`}>
        <div className="mpm-head">
          <span className="mpm-title" title={label}>
            {label}
          </span>
          {annotating ? (
            <button
              type="button"
              className="icon-btn mpm-action"
              onClick={() => setMode("preview")}
              aria-label={t("プレビューに戻る")}
              title={t("プレビューに戻る")}
            >
              <Undo2 size={15} />
            </button>
          ) : canAnnotate ? (
            <button
              type="button"
              className="icon-btn mpm-action"
              onClick={enterAnnotate}
              aria-label={t("画像を編集")}
              title={t("画像を編集")}
            >
              <Pencil size={15} />
            </button>
          ) : null}
          <MediaDownload
            className="icon-btn mpm-action"
            url={target.url}
            downloadUrl={target.downloadUrl}
            aria-label={t("ダウンロード")}
            title={t("ダウンロード")}
          >
            <Download size={15} />
          </MediaDownload>
          <button
            type="button"
            className="icon-btn mpm-action"
            onClick={onClose}
            aria-label={t("閉じる")}
            title={t("閉じる")}
          >
            <X size={15} />
          </button>
        </div>
        {isImage ? (
          <>
            {canAnnotate && annotateOpened && target.annotate ? (
              <div className="mpm-annotate-slot" hidden={!annotating}>
                <ImageAnnotator
                  target={{ url: annotateUrl, label, ...target.annotate }}
                  onSaved={(result) => onAnnotationSaved?.(result)}
                  onClose={() => setMode("preview")}
                />
              </div>
            ) : null}
            {!annotating ? <ZoomableImage src={target.url} alt={label} /> : null}
          </>
        ) : target.kind === "video" ? (
          <VideoPlayer url={target.url} downloadUrl={target.downloadUrl} />
        ) : (
          <AudioPlayer url={target.url} downloadUrl={target.downloadUrl} />
        )}
      </div>
      {mode === "confirm" && rasterInfo ? (
        // Compact, content-sized confirmation in the existing dialog pattern (same as node delete).
        <VeilDialog
          label={
            rasterInfo.meaning === "unverified"
              ? t("アニメーション未確認")
              : rasterInfo.format === "SVG"
                ? t("SVG画像に注釈")
                : rasterInfo.meaning === "animation"
                  ? t("アニメーション画像に注釈")
                  : t("{{format}}画像に注釈", { format: rasterInfo.format })
          }
          onClose={() => setMode("preview")}
        >
          <h2>
            {rasterInfo.meaning === "unverified"
              ? t("アニメーション未確認")
              : rasterInfo.format === "SVG"
                ? t("SVG画像に注釈")
                : rasterInfo.meaning === "animation"
                  ? t("アニメーション画像に注釈")
                  : t("{{format}}画像に注釈", { format: rasterInfo.format })}
          </h2>
          <p style={{ fontSize: 12, margin: 0, color: "var(--ed-ink, var(--ink))" }}>
            {rasterInfo.meaning === "unverified"
              ? t(
                  "この画像にアニメーションがあるか確認できませんでした。しばらくしてからもう一度お試しください。元の画像はそのまま残ります。",
                )
              : rasterInfo.format === "SVG"
                ? t(
                    "注釈にはラスター化した画像を使い、編集後は新しいPNG画像として保存します。元のSVGはそのまま残ります。",
                  )
                : rasterInfo.meaning === "animation"
                  ? t(
                      "注釈には1コマ目を使い、編集後は新しいPNG画像として保存します。元の{{format}}はそのまま残ります。",
                      { format: rasterInfo.format },
                    )
                  : t(
                      "注釈には1コマ目を使います。アニメーションがある場合、その動きは保存されません。編集後は新しいPNG画像として保存し、元の{{format}}はそのまま残します。",
                      { format: rasterInfo.format },
                    )}
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ minHeight: 44, minWidth: 44 }}
              autoFocus
              onClick={() => setMode("preview")}
            >
              {t("キャンセル")}
            </button>
            {rasterInfo.meaning !== "unverified" && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                style={{ minHeight: 44, minWidth: 44 }}
                onClick={confirmAnnotate}
              >
                {rasterInfo.format === "SVG" ? t("PNG画像に注釈する") : t("1コマ目に注釈する")}
              </button>
            )}
          </div>
        </VeilDialog>
      ) : null}
    </VeilDialog>
  );
}
