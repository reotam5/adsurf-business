import { Download, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { VeilDialog } from "./veil-dialog";
import { VideoPlayer } from "./video-player";
import { AudioPlayer } from "./audio-player";

// PRV (todo-01M6Z02PXE3XT97GHTWBBCF86A; user phonemsg-01M6Z02G88SR596Y22N31R4KQW):
// large preview of the actual media behind a canvas node. Reuses the shared
// VeilDialog shell so Esc / veil-click dismiss, focus restore and Tab wrapping
// behave like every other canvas popup. Shows the real asset only - never a
// planned composition. Playback reuses the existing players, so their controls,
// error states and retry paths behave exactly as on the node.
export type MediaPreviewTarget = {
  kind: "image" | "video" | "audio";
  url: string;
  downloadUrl?: string | null;
  label?: string;
};

export function MediaPreviewModal({ target, onClose }: { target: MediaPreviewTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const label = target.label?.trim() || t("メディア");
  return (
    <VeilDialog label={t("{{label}}のプレビュー", { label })} onClose={onClose}>
      <div className="media-preview-modal">
        <div className="mpm-head">
          <span className="mpm-title" title={label}>{label}</span>
          <a className="icon-btn mpm-action" href={target.downloadUrl ?? target.url} download target="_blank" rel="noreferrer" aria-label={t("ダウンロード")} title={t("ダウンロード")}><Download size={15} /></a>
          <button type="button" className="icon-btn mpm-action" onClick={onClose} aria-label={t("閉じる")} title={t("閉じる")}><X size={15} /></button>
        </div>
        {target.kind === "image" ? (
          <img className="mpm-media" src={target.url} alt={label} />
        ) : target.kind === "video" ? (
          <VideoPlayer url={target.url} downloadUrl={target.downloadUrl} />
        ) : (
          <AudioPlayer url={target.url} downloadUrl={target.downloadUrl} />
        )}
      </div>
    </VeilDialog>
  );
}
