// project-document.ts - THE shared VED entity document shape and codec.
//
// The server entity document (app/video-edit.ts) is a full fork
// SerializedProject PLUS the VED media reference map. One type, one empty
// document builder, one split/join codec - used by BOTH the server
// (EMPTY_DOCUMENT, validator, reducer) and the web entity adapter, so an
// MCP-created version-1 row and an editor-created project are the same shape
// (3156 review blockers 1+2).
//
// mediaAssets: fork mediaId -> OWNED AdSurf asset UUID (+ display metadata).
// The fork's own MediaStore (IndexedDB blobs) is a scratch/cache layer in the
// AdSurf port; the durable media binding lives HERE, inside the entity
// document. The adapter preserves this field across load/save cycles - the
// editor's own save path (StorageService.saveProject) never sees it.
import type { SerializedProject } from "../services/storage/types.js";
// VED host chrome localization: default scene name through the shared
// i18next default instance (JA key, EN value in apps/web i18n.ts).
import i18n from "i18next";
import type { FrameRate } from "opencut-wasm";
import type { DeclaredFontFace } from "../fonts/bundled-fonts.js";
import { ZERO_MEDIA_TIME } from "./time-core.js";

export type VedMediaKind = "video" | "image" | "audio";

export type VedMediaAssetRef = {
  // Fork-side media id (element.mediaId resolves through this map).
  id: string;
  // OWNED AdSurf studio_assets row id (UUID). Elements never carry asset
  // ids directly.
  assetId: string;
  kind?: VedMediaKind;
  // Display metadata only (name/duration); the asset row is authoritative.
  name?: string;
  hasAudio?: boolean;
  sourceDuration?: number;
  // Server-normalized from actual owned bytes, never client-authorized license.
  catalogSource?: {
    catalog: string;
    catalogId: string;
    creator: string;
    sourceUrl: string;
    license: string;
    licenseUrl: string;
    packVersion: string;
    packSha256: string;
    sourceMember: string;
    sourceSha256: string;
    sha256: string;
    transformation: string;
  };
};

export type VedProjectDocument = SerializedProject & {
  mediaAssets: VedMediaAssetRef[];
  autoAppendedAssetIds?: string[];
  // Durable font identity (HIS font parity): every network face the UI
  // loaded, with its exact stylesheet URL. The headless render page loads
  // precisely these declared assets, so a UI-applied family renders with
  // the same real face instead of failing closed or substituting.
  fonts?: DeclaredFontFace[];
};

// Full SerializedProject-compatible empty document. Constants mirror the
// fork's createNewProject (project-manager.ts) without importing the wasm-
// chained modules (this file loads in the API server too): MAIN_TRACK_NAME
// "Main Track" (timeline/placement/main-track.ts), DEFAULT_FPS 30
// (fps/defaults), DEFAULT_CANVAS_SIZE 1920x1080 (canvas/sizes),
// DEFAULT_BACKGROUND_COLOR "#000000" (background/color),
// CURRENT_PROJECT_VERSION 31 (services/storage/migrations).
export function buildEmptyVedDocument({ id, name }: { id: string; name?: string }): VedProjectDocument {
  const now = new Date(0).toISOString(); // epoch: real timestamps land on first save
  const sceneId = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `scene-${id}`;
  const mainTrackId =
    typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `track-${id}`;
  return {
    metadata: {
      id,
      name: name ?? "Untitled Project",
      thumbnail: undefined,
      duration: ZERO_MEDIA_TIME,
      createdAt: now,
      updatedAt: now,
    },
    scenes: [
      {
        id: sceneId,
        name: i18n.t("メインシーン"),
        isMain: true,
        tracks: {
          main: { id: mainTrackId, name: "Main Track", type: "video", elements: [], muted: false, hidden: false },
          overlay: [],
          audio: [],
        },
        bookmarks: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    currentSceneId: sceneId,
    settings: {
      fps: { numerator: 30, denominator: 1 } satisfies FrameRate,
      canvasSize: { width: 1920, height: 1080 },
      canvasSizeMode: "preset",
      lastCustomCanvasSize: null,
      originalCanvasSize: null,
      background: { type: "color", color: "#000000" },
    },
    version: 31,
    mediaAssets: [],
  } as VedProjectDocument;
}

// Split/join codec: the editor-facing SerializedProject and the VED-only
// fields. split() tolerates missing mediaAssets/fonts (legacy rows) as [].
export function splitVedDocument(document: unknown): {
  project: SerializedProject;
  mediaAssets: VedMediaAssetRef[];
  fonts: DeclaredFontFace[];
  autoAppendedAssetIds: string[];
} {
  const doc = (document ?? {}) as Partial<VedProjectDocument>;
  const { mediaAssets, fonts, autoAppendedAssetIds, ...project } = doc;
  return {
    project: project as SerializedProject,
    autoAppendedAssetIds: Array.isArray(autoAppendedAssetIds) ? [...autoAppendedAssetIds] : [],
    mediaAssets: Array.isArray(mediaAssets) ? (mediaAssets as VedMediaAssetRef[]) : [],
    fonts: Array.isArray(fonts) ? (fonts as DeclaredFontFace[]) : [],
  };
}

export function joinVedDocument(
  project: SerializedProject,
  mediaAssets: VedMediaAssetRef[],
  fonts: DeclaredFontFace[] = [],
  autoAppendedAssetIds: string[] = [],
): VedProjectDocument {
  return { ...(project as Record<string, unknown>), mediaAssets, fonts, autoAppendedAssetIds } as VedProjectDocument;
}
