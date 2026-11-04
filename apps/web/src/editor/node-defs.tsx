import { Image, Video, Mic, Music, Sparkles, Type, Bot, Upload, Layers } from "lucide-react";
import type { MediaType } from "../api";

// Canonical backend kinds: image/video/voice/sfx/bgm/text/llm/upload/preview.
// Image editing is an image MODEL under kind "image", not a separate kind.
export const KIND_META: Record<string, { label: string; icon: any; media: MediaType; accepts: MediaType[] }> = {
  image:  { label: "画像生成",     icon: Image,    media: "image", accepts: ["image", "text"] },
  video:  { label: "動画生成",     icon: Video,    media: "video", accepts: ["image", "text"] },
  voice:  { label: "音声生成",     icon: Mic,      media: "audio", accepts: ["text"] },
  sfx:    { label: "効果音",       icon: Sparkles, media: "audio", accepts: ["text"] },
  bgm:    { label: "BGM",         icon: Music,    media: "audio", accepts: ["text"] },
  text:   { label: "テキスト",     icon: Type,     media: "text",  accepts: [] },
  llm:    { label: "LLM",         icon: Bot,      media: "text",  accepts: ["text"] },
  upload: { label: "アップロード", icon: Upload,   media: "any",   accepts: [] },
  preview:{ label: "合成プレビュー", icon: Layers,  media: "video", accepts: ["video", "audio", "image"] },
};

export const mediaOfKind = (kind: string): MediaType => KIND_META[kind]?.media ?? "any";
export const kindLabel = (kind: string) => KIND_META[kind]?.label ?? kind;
export const kindIcon = (kind: string) => KIND_META[kind]?.icon ?? Type;

export const PALETTE_ORDER = ["image", "video", "voice", "sfx", "bgm", "llm", "text", "preview", "upload"];
