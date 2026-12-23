import { Command, type CommandResult } from "../base-command.js";
import { EditorCore } from "../../core/index.js";
import type { MediaAsset } from "../../media/types.js";
import { buildWaveformSourceKey } from "../../media/waveform-summary.js";
import { storageService } from "../../services/storage/service.js";
import type { MediaPersistenceOverride } from "../../services/storage/service.js";
import { videoCache } from "../../services/video-cache/service.js";
import { waveformCache } from "../../services/waveform-cache/service.js";
import { hasMediaId } from "../../timeline/element-utils.js";
import type { SceneTracks } from "../../timeline/index.js";

export class RemoveMediaAssetCommand extends Command {
  private savedAssets: MediaAsset[] | null = null;

  private savedScenes: ReturnType<EditorCore["scenes"]["getScenes"]> | null = null;

  private savedActiveSceneId: string | undefined;

  private removedAsset: MediaAsset | null = null;

  constructor({ projectId, assetId }: { projectId: string; assetId: string }) {
    super();
    this.projectId = projectId;
    this.assetId = assetId;
  }

  private projectId: string;

  private assetId: string;

  // Captured at execute() (HIS arch A): the undo's restore must target the
  // persistence override that handled THIS removal's delete - never a
  // later session's global override.
  private capturedOverride: MediaPersistenceOverride | null = null;

  execute(): CommandResult | undefined {
    const editor = EditorCore.getInstance();
    const assets = editor.media.getAssets();

    this.savedAssets = [...assets];
    this.savedScenes = structuredClone(editor.scenes.getScenes());
    this.savedActiveSceneId = editor.scenes.getActiveScene().id;

    this.removedAsset = assets.find((media) => media.id === this.assetId) ?? null;

    if (!this.removedAsset) {
      console.error("Media asset not found:", this.assetId);
      return;
    }

    if (this.removedAsset.url) {
      URL.revokeObjectURL(this.removedAsset.url);
    }

    if (this.removedAsset.thumbnailUrl) {
      URL.revokeObjectURL(this.removedAsset.thumbnailUrl);
    }

    videoCache.clearVideo({ mediaId: this.assetId });
    waveformCache.clearSource({
      sourceKey: buildWaveformSourceKey({
        kind: "media",
        id: this.assetId,
      }),
    });

    editor.media.setAssets({
      assets: assets.filter((media) => media.id !== this.assetId),
    });

    // Remove references in every scene atomically. The outer command owns
    // all scene before-states; undo cannot depend on nested history entries.
    const removeFromTrack = <
      T extends SceneTracks["main"] | SceneTracks["overlay"][number] | SceneTracks["audio"][number],
    >(
      track: T,
    ): T =>
      ({
        ...track,
        elements: track.elements.filter((element) => !hasMediaId(element) || element.mediaId !== this.assetId),
      }) as T;
    editor.scenes.setScenes({
      scenes: editor.scenes.getScenes().map((scene) => ({
        ...scene,
        tracks: {
          ...scene.tracks,
          main: removeFromTrack(scene.tracks.main),
          overlay: scene.tracks.overlay.map(removeFromTrack),
          audio: scene.tracks.audio.map(removeFromTrack),
        },
      })),
      activeSceneId: this.savedActiveSceneId,
    });
    editor.save.markDirty();

    this.capturedOverride = storageService.getMediaPersistenceOverride();
    storageService.deleteMediaAsset({ projectId: this.projectId, id: this.assetId }).catch((error) => {
      console.error("Failed to delete media item:", error);
    });
  }

  undo(): void {
    const editor = EditorCore.getInstance();

    if (this.savedAssets && this.removedAsset) {
      const restoredAsset: MediaAsset = {
        ...this.removedAsset,
        url: URL.createObjectURL(this.removedAsset.file),
      };

      editor.media.setAssets({
        assets: this.savedAssets.map((a) => (a.id === this.assetId ? restoredAsset : a)),
      });

      const persistence: MediaPersistenceOverride | typeof storageService = this.capturedOverride ?? storageService;
      persistence
        .saveMediaAsset({
          projectId: this.projectId,
          mediaAsset: restoredAsset,
        })
        .catch((error) => {
          console.error("Failed to restore media item on undo:", error);
        });
    }

    if (this.savedScenes) {
      editor.scenes.setScenes({ scenes: structuredClone(this.savedScenes), activeSceneId: this.savedActiveSceneId });
      editor.save.markDirty();
    }
  }
}
