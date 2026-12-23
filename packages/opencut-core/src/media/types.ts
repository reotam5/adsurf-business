import type { MediaAssetData } from "../services/storage/types.js";

export type MediaType = "image" | "video" | "audio";

export interface MediaAsset extends Omit<MediaAssetData, "size" | "lastModified"> {
  file: File;
  url?: string;
}
