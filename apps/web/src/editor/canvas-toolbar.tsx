import {
  AudioLines,
  Bot,
  GalleryThumbnails,
  Film,
  Diff,
  Hand,
  Image as ImageIcon,
  MousePointer2,
  Music,
  Sparkles,
  Type as TypeIcon,
  Upload,
  Video,
} from "lucide-react";
import { kindLabel } from "./node-definition";
import "./canvas-toolbar.css";
import { useTranslation } from "react-i18next";

export type CanvasToolbarMode = "select" | "pan";
export type CanvasToolbarKind =
  | "image"
  | "video"
  | "voice"
  | "sfx"
  | "preview"
  | "video_edit"
  | "text"
  | "upload"
  | "bgm"
  | "llm"
  | "image-diff";

export type CanvasToolbarProps = {
  mode: CanvasToolbarMode;
  onModeChange: (mode: CanvasToolbarMode) => void;
  onAddNode: (kind: CanvasToolbarKind) => void;
  disabled?: boolean;
  /** Catalog gating: when provided, only these kinds are offered (mirrors the existing
      palette filtering by catalog.nodeTypes, so unavailable node buttons are never shown
      enabled). Omit to offer every canonical kind. */
  availableKinds?: readonly string[];
};

// Native Flows bottom toolbar (selected tutorial, UI raw ~170s): left pill select + hand,
// right pill 7 add-node glyphs. Glyph mapping is inferred from the native toolbar, not proven
// identity: voice slot = vertical-bar waveform (AudioLines), sfx slot = burst (Sparkles, kept
// consistent with the app-wide SFX kind icon), preview slot = screen over layers
// (GalleryThumbnails; lucide has no exact screen-with-image-and-stand glyph). Tooltips and
// aria-labels name the actual AdSurf kinds.
const PRIMARY: { kind: CanvasToolbarKind; Icon: typeof ImageIcon }[] = [
  { kind: "image", Icon: ImageIcon },
  { kind: "video", Icon: Video },
  { kind: "voice", Icon: AudioLines },
  { kind: "sfx", Icon: Sparkles },
  { kind: "preview", Icon: GalleryThumbnails },
  { kind: "video_edit", Icon: Film },
  { kind: "text", Icon: TypeIcon },
  { kind: "upload", Icon: Upload },
  { kind: "bgm", Icon: Music },
  { kind: "llm", Icon: Bot },
  { kind: "image-diff", Icon: Diff },
];

export function CanvasToolbar({ mode, onModeChange, onAddNode, disabled, availableKinds }: CanvasToolbarProps) {
  const { t } = useTranslation();
  const gated = availableKinds ? new Set<string>(availableKinds) : null;
  const primary = gated ? PRIMARY.filter(({ kind }) => gated.has(kind)) : PRIMARY;
  return (
    <div className="actb-bar" role="toolbar" aria-label={t("キャンバスツール")} aria-disabled={disabled || undefined}>
      <div className="actb-group" role="group" aria-label={t("キャンバス操作")}>
        <button
          type="button"
          className={`actb-btn${mode === "select" ? " active" : ""}`}
          title={t("選択")}
          aria-label={t("選択")}
          aria-pressed={mode === "select"}
          disabled={disabled}
          onClick={() => onModeChange("select")}
        >
          <MousePointer2 size={15} />
        </button>
        <button
          type="button"
          className={`actb-btn${mode === "pan" ? " active" : ""}`}
          title={t("移動")}
          aria-label={t("移動")}
          aria-pressed={mode === "pan"}
          disabled={disabled}
          onClick={() => onModeChange("pan")}
        >
          <Hand size={15} />
        </button>
      </div>
      <div className="actb-group" role="group" aria-label={t("ノードを追加")}>
        {primary.map(({ kind, Icon }) => (
          <button
            key={kind}
            type="button"
            className="actb-btn"
            title={kindLabel(kind)}
            aria-label={kindLabel(kind)}
            disabled={disabled}
            onClick={() => onAddNode(kind)}
          >
            <Icon size={15} />
          </button>
        ))}
      </div>
    </div>
  );
}
