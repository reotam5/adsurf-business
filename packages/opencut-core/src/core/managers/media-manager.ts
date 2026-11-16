import type { EditorCore } from "../index.js";
import { toast } from "sonner";
import type { MediaAsset } from "../../media/types.js";
import { storageService } from "../../services/storage/service.js";
import { generateUUID } from "../../utils/id.js";
import { videoCache } from "../../services/video-cache/service.js";
import { waveformCache } from "../../services/waveform-cache/service.js";
import { BatchCommand, RemoveMediaAssetCommand } from "../../commands/index.js";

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
		// Capture THIS operation's session gate at ENTRY (HIS v16 group 7):
		// reading the mutable property after the await would consult a NEW
		// session's live gate and let a stale operation ratchet into it.
		const gate = this.sessionGate;
		const newAsset: MediaAsset = {
			...asset,
			id: generateUUID(),
		};

		this.assets = [...this.assets, newAsset];
		this.notify();

		try {
			await storageService.saveMediaAsset({ projectId, mediaAsset: newAsset });
			// Session gate (HIS v15: asset-membership alone is not a
			// generation gate - a disposed session's membership can still be
			// true while a NEW session already owns the editor). The owning
			// session installs a liveness check; a stale session's in-flight
			// save rolls its asset back and never ratchets FPS.
			if (gate && !gate()) {
				this.assets = this.assets.filter((existing) => existing.id !== newAsset.id);
				this.notify();
				return null;
			}
			// Membership gate (HIS v13 area 3): if the asset was rolled back
			// while the save was in flight, the ratchet must not mutate a
			// project this import no longer belongs to.
			if (!this.assets.some((existing) => existing.id === newAsset.id)) {
				return null;
			}
			this.editor.project.ratchetFpsForImportedMedia({
				importedAssets: [newAsset],
			});
			return newAsset;
		} catch (error) {
			console.error("Failed to save media asset:", error);
			this.assets = this.assets.filter((asset) => asset.id !== newAsset.id);
			this.notify();

			if (storageService.isQuotaExceededError({ error })) {
				toast.error("Not enough browser storage", {
					description: error instanceof Error ? error.message : undefined,
				});
			}

			return null;
		}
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

	removeMediaAssets({
		projectId,
		ids,
	}: {
		projectId: string;
		ids: string[];
	}): void {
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
						uniqueIds.map((id) =>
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
			await Promise.all(
				mediaIds.map((id) =>
					storageService.deleteMediaAsset({ projectId, id }),
				),
			);
		} catch (error) {
			console.error("Failed to clear media assets from storage:", error);
		}
	}

	/** Session-scoped admission gate (HIS v15). The owning editing session
	 *  installs a liveness check; async completions (post-save FPS ratchet)
	 *  apply only while THAT session is still the live owner. Cleared on
	 *  session teardown. */
	private sessionGate: (() => boolean) | null = null;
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
