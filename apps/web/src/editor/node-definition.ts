import { Image, Video, Mic, Music, Sparkles, Type, Bot, Upload, Layers, type LucideIcon } from "lucide-react";
import i18n from "../i18n";
import type { MediaType, ModelInfo, ModelInputRole, WireType } from "../api";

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
  get wide(): boolean { return false; }
  /** Media types this kind's input ports can accept (creation hints only;
   *  the authoritative contract is the selected model's capabilities). */
  readonly accepts: MediaType[] = [];
  /** Placeholder for the node's prompt field, or null when it has none. */
  readonly promptPlaceholder: string | null = null;
  /** Input ports come from the selected model's server-declared capabilities. */
  inputsFor(model?: ModelInfo): ModelInputRole[] { return model?.capabilities?.inputs ?? []; }
  /** Output type comes from the model's capabilities; utility nodes declare theirs. */
  outputFor(model?: ModelInfo): WireType | null { return model?.capabilities?.output?.type === "resolvable" ? null : (model?.capabilities?.output?.type ?? null); }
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
  ) { super(); }
  override get wide() { return this.media === "video"; }
}

/** Text input node: authored text that feeds model prompt_context inputs. */
export class TextNodeDefinition extends NodeDefinition {
  readonly kind = "text";
  readonly label = i18n.t("テキスト");
  readonly icon = Type;
  readonly media: MediaType = "text";
  override readonly executable = false;
  override readonly promptPlaceholder = i18n.t("テキストを入力…");
  override outputFor(): WireType | null { return "text"; }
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

/** Registered node kinds. image/video/voice/sfx/bgm/llm are model kinds;
 *  preview is the local composition model kind; text/upload are utility nodes. */
export const NODE_DEFINITIONS: NodeDefinition[] = [
  new ModelNodeDefinition("image", i18n.t("画像生成"), Image, "image", ["image", "text"], i18n.t("画像を説明してください…（編集モデルもここ）")),
  new ModelNodeDefinition("video", i18n.t("動画生成"), Video, "video", ["image", "text"], i18n.t("動画を説明してください…")),
  new ModelNodeDefinition("voice", i18n.t("音声生成"), Mic, "audio", ["text"], i18n.t("読み上げる文章を入力…")),
  new ModelNodeDefinition("sfx", i18n.t("効果音"), Sparkles, "audio", ["text"], i18n.t("効果音を説明してください…")),
  new ModelNodeDefinition("bgm", i18n.t("BGM"), Music, "audio", ["text"], i18n.t("曲の雰囲気を説明してください…")),
  new ModelNodeDefinition("llm", i18n.t("LLM"), Bot, "text", ["text"], i18n.t("指示を入力…")),
  new ModelNodeDefinition("preview", i18n.t("合成プレビュー"), Layers, "video", ["video", "audio", "image"]),
  new TextNodeDefinition(),
  new UploadNodeDefinition(),
];

const BY_KIND = new Map(NODE_DEFINITIONS.map((d) => [d.kind, d]));
const fallbackCache = new Map<string, NodeDefinition>();

/** The definition for a kind. Unknown (legacy) kinds get a generic model
 *  definition so old graphs still render; they simply have no palette entry. */
export function nodeDefinition(kind: string): NodeDefinition {
  const known = BY_KIND.get(kind);
  if (known) return known;
  let fallback = fallbackCache.get(kind);
  if (!fallback) { fallback = new ModelNodeDefinition(kind, kind, Sparkles, "any"); fallbackCache.set(kind, fallback); }
  return fallback;
}

export const kindLabel = (kind: string): string => nodeDefinition(kind).label;
export const kindIcon = (kind: string): LucideIcon => nodeDefinition(kind).icon;
export const mediaOfKind = (kind: string): MediaType => nodeDefinition(kind).media;

/** Palette order for the add-node menu and toolbar. */
export const PALETTE_ORDER = ["image", "video", "voice", "sfx", "bgm", "llm", "text", "upload", "preview"];
