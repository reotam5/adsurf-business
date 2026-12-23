import type { EditorCore } from "../index.js";
import { toast } from "sonner";
import type { MediaAsset } from "../../media/types.js";
import { storageService } from "../../services/storage/service.js";
import { videoCache } from "../../services/video-cache/service.js";
import { waveformCache } from "../../services/waveform-cache/service.js";
import { AddMediaAssetCommand, BatchCommand, RemoveMediaAssetCommand } from "../../commands/index.js";

export class MediaManager {
  private assets: MediaAsset[] = [];

  private isLoading = false;

  private listeners = new Set<() => void>();

  constructor(private editor: EditorCore) {}

  async addMediaAsset({
    projectId,
    asset,
  }: {
    projectId: string;
    asset: Omit<MediaAsset, "id">;
  }): Promise<MediaAsset | null> {
    const gate = this.sessionGate;
    if (gate && !gate()) throw new Error("Media session unavailable");
    const command = new AddMediaAssetCommand({ projectId, asset });
    this.editor.command.execute({ command });
    try {
      await command.settled();
    } catch (error) {
      await this.editor.command.settleAction().catch(() => {});
      throw error;
    }

    await this.editor.command.settleAction();
    if (gate && !gate()) return null;
    return this.assets.find((entry) => entry.id === command.getAssetId()) ?? null;
  }

  /** One picker/drop gesture, all concrete Add/Insert commands composed
   * synchronously before the host's one media-settle history capture. */
  async importMediaAssets({
    projectId,
    assets,
    onAsset,
  }: {
    projectId: string;
    assets: Array<Omit<MediaAsset, "id">>;
    onAsset?: (asset: MediaAsset) => void;
  }): Promise<MediaAsset[]> {
    const gate = this.sessionGate;
    if (gate && !gate()) throw new Error("Media session unavailable");
    const commands: AddMediaAssetCommand[] = [];
    const created: MediaAsset[] = [];
    this.editor.command.executeGroup({
      label: assets.length === 1 ? "Import media" : `Import ${assets.length} media files`,
      run: () => {
        for (const asset of assets) {
          const command = new AddMediaAssetCommand({ projectId, asset });
          this.editor.command.execute({ command });
          commands.push(command);
          const entry = this.assets.find((item) => item.id === command.getAssetId());
          if (!entry) throw new Error("Imported media was not registered");
          created.push(entry);
          onAsset?.(entry);
        }
      },
    });
    // Await every attempt, including failures, before reporting the group.
    // The actual Add command owns per-attempt rollback; host drain retains
    // failures until verified rollback/dismissal, never an upload success.
    const outcomes = await Promise.allSettled(commands.map((command) => command.settled()));
    const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    if (failed) {
      await this.editor.command.settleAction().catch(() => {});
      throw failed.reason;
    }

    await this.editor.command.settleAction();
    if (gate && !gate()) return [];
    return created.filter((asset) => this.assets.some((item) => item.id === asset.id));
  }

  // VED media bridge: server-backed assets are persisted in the VED
  // document's mediaAssets map (via the entity adapter), NOT in
  // IndexedDB/OPFS. This registers the fetched File in memory only.
  registerServerMediaAsset({ asset }: { asset: MediaAsset }): MediaAsset {
    if (this.assets.some((a) => a.id === asset.id)) {
      return this.assets.find((a) => a.id === asset.id)!;
    }

    this.assets = [...this.assets, asset];
    this.notify();
    return asset;
  }

  removeMediaAsset({ projectId, id }: { projectId: string; id: string }): void {
    this.removeMediaAssets({ projectId, ids: [id] });
  }

  removeMediaAssets({ projectId, ids }: { projectId: string; ids: string[] }): void {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) {
      return;
    }

    const command =
      uniqueIds.length === 1
        ? new RemoveMediaAssetCommand({
            projectId,
            assetId: uniqueIds[0],
          })
        : new BatchCommand(
            uniqueIds.map(
              (id) =>
                new RemoveMediaAssetCommand({
                  projectId,
                  assetId: id,
                }),
            ),
          );

    this.editor.command.execute({ command });
  }

  async loadProjectMedia({
    projectId,
    shouldApply,
  }: {
    projectId: string;
    // External invalidation gate (HIS v7 blocker 5): the loaded list must
    // not land after a newer load superseded this one. Defaults to always
    // apply (plain callers, e.g. legacy flows without a load generation).
    shouldApply?: () => boolean;
  }): Promise<void> {
    this.isLoading = true;
    this.notify();

    let superseded = false;
    try {
      const mediaAssets = await storageService.loadAllMediaAssets({
        projectId,
      });
      if (shouldApply && !shouldApply()) {
        superseded = true;
        return; // superseded: no mutation
      }

      this.assets = mediaAssets;
      this.notify();
    } catch (error) {
      console.error("Failed to load media assets:", error);
      superseded = Boolean(shouldApply && !shouldApply()); // a failure after supersession mutates nothing either (HIS v9 point 3)
    } finally {
      // The finally respects the same gate (HIS v8 blocker 7): a
      // superseded load - success OR failure - does not clear the
      // loading flag or notify; the newer load owns both.
      if (!superseded) {
        this.isLoading = false;
        this.notify();
      }
    }
  }

  async clearProjectMedia({ projectId }: { projectId: string }): Promise<void> {
    waveformCache.clearAll();

    this.assets.forEach((asset) => {
      if (asset.url) {
        URL.revokeObjectURL(asset.url);
      }

      if (asset.thumbnailUrl) {
        URL.revokeObjectURL(asset.thumbnailUrl);
      }
    });

    const mediaIds = this.assets.map((asset) => asset.id);
    this.assets = [];
    this.notify();

    try {
      await Promise.all(mediaIds.map((id) => storageService.deleteMediaAsset({ projectId, id })));
    } catch (error) {
      console.error("Failed to clear media assets from storage:", error);
    }
  }

  /** Session-scoped admission gate (HIS v15). The owning editing session
   *  installs a liveness check; async completions (post-save FPS ratchet)
   *  apply only while THAT session is still the live owner. Cleared on
   *  session teardown. */
  private sessionGate: (() => boolean) | null = null;

  // Lifetime ownership stays true during an owned close drain.
  private sessionOwnershipGate: (() => boolean) | null = null;

  setSessionOwnershipGate({ gate }: { gate: (() => boolean) | null }): void {
    this.sessionOwnershipGate = gate;
  }

  captureSessionOwnership(): (() => boolean) | null {
    return this.sessionOwnershipGate;
  }

  setSessionGate({ gate }: { gate: (() => boolean) | null }): void {
    this.sessionGate = gate;
  }

  clearAllAssets(): void {
    videoCache.clearAll();
    waveformCache.clearAll();

    this.assets.forEach((asset) => {
      if (asset.url) {
        URL.revokeObjectURL(asset.url);
      }

      if (asset.thumbnailUrl) {
        URL.revokeObjectURL(asset.thumbnailUrl);
      }
    });

    this.assets = [];
    this.notify();
  }

  getAssets(): MediaAsset[] {
    return this.assets;
  }

  setAssets({ assets }: { assets: MediaAsset[] }): void {
    this.assets = assets;
    this.notify();
  }

  isLoadingMedia(): boolean {
    return this.isLoading;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      fn();
    });
  }
}
