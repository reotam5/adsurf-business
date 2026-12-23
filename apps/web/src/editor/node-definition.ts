import {
  Image,
  Video,
  Mic,
  Music,
  Sparkles,
  Type,
  Bot,
  Upload,
  Layers,
  Diff,
  Film,
  type LucideIcon,
} from "lucide-react";
import i18n from "../i18n";
import type { Catalog, MediaType, ModelInfo, ModelInputRole, WireType } from "../api";

/**
 * NodeDefinition: the object-oriented base for every node kind on the canvas.
 *
 * One subclass instance per node kind, registered in NODE_DEFINITIONS below.
 * The definition only declares what is genuinely kind-specific: label, icon,
 * media type, palette membership, and which media types its inputs accept as
 * creation hints. Input ports, output type, parameters, and execution all
 * come from the selected model's server-declared capabilities
 * (see model-ports.ts and the api node-studio catalog) - never from
 * model-id special cases here or in the node component.
 *
 * Extend the canvas with a new node kind by adding a NodeDefinition entry.
 * Extend model support by adding a catalog model whose kind matches an
 * existing definition. Do not add branches keyed on a specific model id.
 */
export abstract class NodeDefinition {
  abstract readonly kind: string;

  abstract readonly label: string;

  abstract readonly icon: LucideIcon;

  abstract readonly media: MediaType;

  /** Whether the kind appears in the add-node palette. */
  readonly palette: boolean = true;

  /** Utility nodes (text, upload) are never quoted or run; model nodes are. */
  readonly executable: boolean = true;

  /** Wide card layout (video-style preview area). */
  get wide(): boolean {
    return false;
  }

  /** Media types this kind's input ports can accept (creation hints only;
   *  the authoritative contract is the selected model's capabilities). */
  readonly accepts: MediaType[] = [];

  /** Whether the node renders a connectable output socket. Viewer-only kinds
   *  (image-diff) inspect their inputs and produce no bindable output. */
  readonly hasOutput: boolean = true;

  /** Placeholder for the node's prompt field, or null when it has none. */
  readonly promptPlaceholder: string | null = null;

  /** Input ports come from the selected model's server-declared capabilities. */
  inputsFor(model?: ModelInfo): ModelInputRole[] {
    return model?.capabilities?.inputs ?? [];
  }

  /** Output type comes from the model's capabilities; utility nodes declare theirs. */
  outputFor(model?: ModelInfo): WireType | null {
    return model?.capabilities?.output?.type === "resolvable" ? null : (model?.capabilities?.output?.type ?? null);
  }
}

/** Generic AI model node (image/video/voice/sfx/bgm/llm/preview). Ports and
 *  parameters come from the catalog model; the base renders any model of the kind. */
export class ModelNodeDefinition extends NodeDefinition {
  constructor(
    readonly kind: string,
    readonly label: string,
    readonly icon: LucideIcon,
    readonly media: MediaType,
    readonly accepts: MediaType[] = [],
    readonly promptPlaceholder: string | null = null,
  ) {
    super();
  }

  override get wide() {
    return this.media === "video";
  }
}

/** Text input node: authored text that feeds model prompt_context inputs. */
export class TextNodeDefinition extends NodeDefinition {
  readonly kind = "text";

  readonly label = i18n.t("テキスト");

  readonly icon = Type;

  readonly media: MediaType = "text";

  override readonly executable = false;

  override readonly promptPlaceholder = i18n.t("テキストを入力…");

  override outputFor(): WireType | null {
    return "text";
  }
}

/** Upload node: an uploaded media file that feeds model media inputs. Its
 *  output kind is whatever file the user uploaded (data.outputKind). */
export class UploadNodeDefinition extends NodeDefinition {
  readonly kind = "upload";

  readonly label = i18n.t("アップロード");

  readonly icon = Upload;

  readonly media: MediaType = "any";

  override readonly executable = false;
}

/** Image-diff node (DIF): a viewer that compares two of its wired image
 *  inputs (red/cyan overlay or divider slider). Client-rendered only - never
 *  quoted, run or charged - and it has no output socket, so nothing downstream
 *  can bind a comparison. */
export class ImageDiffNodeDefinition extends NodeDefinition {
  readonly kind = "image-diff";

  readonly label = i18n.t("画像比較");

  readonly icon = Diff;

  readonly media: MediaType = "image";

  override readonly executable = false;

  override readonly hasOutput = false;

  override readonly accepts: MediaType[] = ["image"];

  override get wide() {
    return true;
  }
}

/** Video-edit node (VED): a media-connected node whose card carries a compact
 *  timeline and opens the maximized CapCut-class editor. Not on the AI
 *  quote/run execution path - edits are document ops on the per-node edit
 *  entity (app/video-edit.ts). NOTE: executable=false describes ONLY the AI
 *  execution path; it does NOT settle server-render pricing. Local editing
 *  (document ops, in-browser preview) is separate from server render resource
 *  cost - the render pricing seam stays explicit in renderVideoEdit and is a
 *  product decision (main), never inferred from this definition. */
export class VideoEditNodeDefinition extends NodeDefinition {
  readonly kind = "video_edit"; // MUST equal VIDEO_EDIT_NODE_KIND in app/video-edit.ts

  readonly label = i18n.t("動画編集");

  readonly icon = Film;

  readonly media: MediaType = "video";

  override readonly executable = false;

  /** Creation hints: wired media becomes source clips in the edit document. */
  override readonly accepts: MediaType[] = ["video", "image", "audio"];

  override get wide() {
    return true;
  }

  /** The rendered edit resolves from the last successful render job's asset,
   *  not from a model run - see named-output/retained-output idioms. */
  override outputFor(): WireType | null {
    return "video";
  }

  /** Static port contract (HIS v11 area 1): no catalog model backs this kind,
   *  so the base inputsFor(model) would resolve to []. Mirrors the
   *  model-ports.ts capabilities() video_edit case exactly. */
  override inputsFor(): ModelInputRole[] {
    return [
      {
        role: "source_media",
        accepts: ["video", "image", "audio"],
        min: 0,
        max: null,
        required: false,
        mapping: { kind: "field", field: "media" },
        doc: i18n.t("編集するメディア"),
      },
    ];
  }
}

/** Registered node kinds. image/video/voice/sfx/bgm/llm are model kinds;
 *  preview is the local composition model kind; text/upload are utility nodes. */
export const NODE_DEFINITIONS: NodeDefinition[] = [
  new ModelNodeDefinition("image", i18n.t("画像生成"), Image, "image", ["image", "text"], i18n.t("プロンプト…")),
  new ModelNodeDefinition(
    "video",
    i18n.t("動画生成"),
    Video,
    "video",
    ["image", "text"],
    i18n.t("動画を説明してください…"),
  ),
  new ModelNodeDefinition("voice", i18n.t("音声生成"), Mic, "audio", ["text"], i18n.t("読み上げる文章を入力…")),
  new ModelNodeDefinition("sfx", i18n.t("効果音"), Sparkles, "audio", ["text"], i18n.t("効果音を説明してください…")),
  new ModelNodeDefinition("bgm", i18n.t("BGM"), Music, "audio", ["text"], i18n.t("曲の雰囲気を説明してください…")),
  new ModelNodeDefinition("llm", i18n.t("LLM"), Bot, "text", ["text"], i18n.t("指示を入力…")),
  new ModelNodeDefinition("preview", i18n.t("合成プレビュー"), Layers, "video", ["video", "audio", "image"]),
  new TextNodeDefinition(),
  new UploadNodeDefinition(),
  new ImageDiffNodeDefinition(),
  new VideoEditNodeDefinition(),
];

const BY_KIND = new Map(NODE_DEFINITIONS.map((d) => [d.kind, d]));
const fallbackCache = new Map<string, NodeDefinition>();

/** The definition for a kind. Unknown (legacy) kinds get a generic model
 *  definition so old graphs still render; they simply have no palette entry. */
export function nodeDefinition(kind: string): NodeDefinition {
  const known = BY_KIND.get(kind);
  if (known) return known;
  let fallback = fallbackCache.get(kind);
  if (!fallback) {
    fallback = new ModelNodeDefinition(kind, kind, Sparkles, "any");
    fallbackCache.set(kind, fallback);
  }

  return fallback;
}

export const kindLabel = (kind: string): string => nodeDefinition(kind).label;
export const kindIcon = (kind: string): LucideIcon => nodeDefinition(kind).icon;
export const mediaOfKind = (kind: string): MediaType => nodeDefinition(kind).media;

/** Palette order for the add-node menu and toolbar. */
export const PALETTE_ORDER = [
  "image",
  "video",
  "voice",
  "sfx",
  "bgm",
  "llm",
  "text",
  "upload",
  "preview",
  "video_edit",
  "image-diff",
];

/** Server policy is shared by every creation entry point, never by saved-node rendering. */
export const canCreateNode = (catalog: Catalog | null, kind: string): boolean =>
  catalog?.nodeTypes.some((type) => type.kind === kind && type.creatable === true) === true;
