import { Command, type CommandResult } from "../base-command.js";
import { EditorCore } from "../../core/index.js";
import { toast } from "sonner";
import type { MediaAsset } from "../../media/types.js";
import { generateUUID } from "../../utils/id.js";
import { storageService } from "../../services/storage/service.js";
import type { MediaPersistenceOverride } from "../../services/storage/service.js";
import type { FrameRate } from "opencut-wasm";
import { hasMediaId } from "../../timeline/element-utils.js";
import { DeleteElementsCommand } from "../timeline/element/delete-elements.js";
import { frameRatesEqual, getHighestImportedVideoFps } from "../../fps/utils.js";
import { UpdateProjectSettingsCommand } from "../project/index.js";

export class AddMediaAssetCommand extends Command {
  private failed = false;

  isObsolete(): boolean {
    return this.failed;
  }

  private persistence: Promise<void> = Promise.resolve();

  settled(): Promise<void> {
    return this.persistence;
  }

  private assetId: string;

  private savedAssets: MediaAsset[] | null = null;

  private createdAsset: MediaAsset | null = null;

  private previousProjectFps: FrameRate | null = null;

  private appliedProjectFps: FrameRate | null = null;

  constructor({ projectId, asset }: { projectId: string; asset: Omit<MediaAsset, "id"> }) {
    super();
    this.projectId = projectId;
    this.asset = asset;
    this.assetId = generateUUID();
  }

  private projectId: string;

  private asset: Omit<MediaAsset, "id">;

  // Captured at execute() (HIS arch A): the undo's delete must target the
  // persistence override that handled THIS attempt's save - never whichever
  // global override a later session has installed when the undo lands.
  // Re-captured on every execute() so a redo in a live session uses that
  // session's override. Null = the default local stores (unchanged path).
  private capturedOverride: MediaPersistenceOverride | null = null;

  // Set by undo() while an upload is still in flight: every late
  // continuation must check this before touching editor state (HIS v13
  // area 4 - the late failure handler used to mutate the CURRENT timeline
  // and assets even after undo).
  private undone = false;

  private attempt = 0;

  private capturedSessionOwnership: (() => boolean) | null = null;

  private ownsSession(): boolean {
    return this.capturedSessionOwnership?.() ?? true;
  }

  private isLive(): boolean {
    if (this.undone || !this.ownsSession()) return false;
    const editor = EditorCore.getInstance();
    return this.createdAsset !== null && editor.media.getAssets().some((asset) => asset.id === this.assetId);
  }

  execute(): CommandResult | undefined {
    // Redo after undo re-arms the liveness fence (HIS arch A): an old
    // attempt's late failure must not suppress THIS attempt's rollback -
    // the per-attempt generation guards that below.
    this.undone = false;
    this.attempt++;
    const editor = EditorCore.getInstance();
    this.capturedSessionOwnership = editor.media.captureSessionOwnership();
    if (!this.ownsSession()) throw new Error("Media session ownership expired");
    this.savedAssets = [...editor.media.getAssets()];

    this.createdAsset = {
      ...this.asset,
      id: this.assetId,
    };

    editor.media.setAssets({
      assets: [...this.savedAssets, this.createdAsset],
    });
    this.previousProjectFps = editor.project.getActiveOrNull()?.settings.fps ?? null;
    this.appliedProjectFps = editor.project.ratchetFpsForImportedMedia({
      importedAssets: [this.createdAsset],
    });

    const attemptAtSave = this.attempt;
    this.capturedOverride = storageService.getMediaPersistenceOverride();
    const persistence: MediaPersistenceOverride | typeof storageService = this.capturedOverride ?? storageService;
    this.persistence = persistence
      .saveMediaAsset({
        projectId: this.projectId,
        mediaAsset: this.createdAsset,
      })
      .catch((error) => {
        // Fenced: an undo (or a save failure already rolled back elsewhere)
        // makes this late failure a no-op - and a superseded attempt's
        // failure never rolls back a NEWER attempt (HIS arch A).
        if (attemptAtSave !== this.attempt || !this.isLive()) throw error;
        this.failed = true;
        console.error("Failed to save media item:", error);

        const currentAssets = editor.media.getAssets();
        editor.media.setAssets({
          assets: currentAssets.filter((asset) => asset.id !== this.assetId),
        });

        const currentTracks = editor.scenes.getActiveScene().tracks;
        const orphanedElements: Array<{ trackId: string; elementId: string }> = [];

        for (const track of [...currentTracks.overlay, currentTracks.main, ...currentTracks.audio]) {
          for (const element of track.elements) {
            if (hasMediaId(element) && element.mediaId === this.assetId) {
              orphanedElements.push({
                trackId: track.id,
                elementId: element.id,
              });
            }
          }
        }

        if (orphanedElements.length > 0) {
          // Rollback must settle even while the close freeze fences new
          // admission (HIS v16 group 7): the public execute() would throw
          // frozen here, leaving orphaned elements in the document the
          // close drain then serializes. The internal entry is limited to
          // session-owned rollback.
          editor.command.executeInternal({ command: new DeleteElementsCommand({ elements: orphanedElements }) });
        }

        this.restoreProjectFpsAfterFailedSave({ editor });

        if (storageService.isQuotaExceededError({ error })) {
          toast.error("Not enough browser storage", {
            description: error instanceof Error ? error.message : undefined,
          });
        }

        throw error;
      });
    void this.persistence.catch(() => {}); // Batch callers surface via host drain.

    return undefined;
  }

  undo(): void {
    if (this.failed || !this.ownsSession()) return;
    // Fence every in-flight upload continuation first (HIS v13 area 4):
    // the per-id chain inside the VED override serializes this delete
    // after the pending upload, so the late binding cannot reappear.
    this.undone = true;
    if (this.savedAssets) {
      const editor = EditorCore.getInstance();
      editor.media.setAssets({ assets: this.savedAssets });
      this.restoreProjectFpsAfterFailedSave({ editor });

      if (this.createdAsset) {
        // Route through the override captured at execute() (HIS arch A):
        // a disposed session's override REJECTS here instead of the call
        // landing on a later session's override and mutating its document.
        const persistence: MediaPersistenceOverride | typeof storageService = this.capturedOverride ?? storageService;
        persistence.deleteMediaAsset({ projectId: this.projectId, id: this.assetId }).catch((error) => {
          console.error("Failed to delete media item on undo:", error);
        });
      }
    }
  }

  redo(): CommandResult | undefined {
    if (this.failed || !this.ownsSession()) return;
    return this.execute();
  }

  getAssetId(): string {
    return this.assetId;
  }

  private restoreProjectFpsAfterFailedSave({ editor }: { editor: EditorCore }): void {
    if (this.previousProjectFps === null || this.appliedProjectFps === null) return;

    const activeProject = editor.project.getActiveOrNull();
    if (!activeProject) return;
    if (
      !this.appliedProjectFps ||
      !frameRatesEqual({
        a: activeProject.settings.fps,
        b: this.appliedProjectFps,
      })
    )
      return;

    const highestRemainingVideoFps = getHighestImportedVideoFps({
      mediaAssets: editor.media.getAssets(),
    });
    const appliedFpsFloat = this.appliedProjectFps.numerator / this.appliedProjectFps.denominator;
    if (highestRemainingVideoFps !== null && highestRemainingVideoFps >= appliedFpsFloat) {
      return;
    }

    new UpdateProjectSettingsCommand({ fps: this.previousProjectFps }).execute();
  }
}
