// entity-projects-adapter.ts - StorageAdapter<SerializedProject> backed by
// the AdSurf video-edit entity (platform/persistence-client.ts).
//
// The fork's StorageService talks to this adapter exactly like it talked to
// IndexedDB; durable state is the per-node server entity. One adapter serves
// ONE node entity: list() returns the single key, remove/clear are refused
// (deletion is a server-side lifecycle decision, not an editor gesture).
//
// mediaAssets preservation (3156 blocker 1): the fork's SerializedProject
// never carries the VED media map. On load the adapter SPLITS it off and
// holds it; every save JOINS the held map back so the server entity never
// loses its media bindings through an editor save. The map changes only via
// ops (media.add_asset / media.remove_asset) or an intake-bridge merge.
//
// Save discipline (3156 blocker 4): saves are serialized on a per-session
// promise queue - a save always uses the version returned by the previous
// settled load/save, never a stale mutable read. After a 409 the adapter
// FREEZES: further set() calls reject until dispose(); the editor shell owns
// reload UX (its close/reload path disposes this adapter and constructs a
// fresh one). The conflict event carries { key, sessionId, currentVersion }
// so a late save from a torn-down session can never dispatch into a new
// overlay of the same entity.
import type { StorageAdapter } from "../services/storage/types.js";
import type { SerializedProject } from "../services/storage/types.js";
import {
	vedPersistence,
	VedVersionConflictError,
	type VedPersistenceConfig,
	type VedProjectRef,
} from "./persistence-client.js";
import {
	buildEmptyVedDocument,
	joinVedDocument,
	splitVedDocument,
	type VedMediaAssetRef,
} from "./project-document.js";
import {
	getDeclaredFontFaces,
	type DeclaredFontFace,
} from "../fonts/bundled-fonts.js";

let nextSessionId = 1;

export class EntityProjectsAdapter implements StorageAdapter<SerializedProject> {
	private readonly client: ReturnType<typeof vedPersistence>;
	readonly sessionId: string;
	private version = 0;
	private mediaAssets: VedMediaAssetRef[] = [];
	private autoAppendedAssetIds: string[] = [];
	// Declared font faces: held from the server document, UNIONED with the
	// faces this session loaded on every save, so a UI-applied family always
	// reaches the render worker with its exact asset identity.
	private fonts: DeclaredFontFace[] = [];
	private queue: Promise<void> = Promise.resolve();
	private queueError: unknown = null;
	private frozen = false;
	private disposed = false;
	// Close-admission freeze (HIS arch A rev2): set by the editor shell at
	// the START of a close drain. New set() admissions reject from that
	// instant, so no timeline edit can slip into the document AFTER the
	// final serialized snapshot begins - the drain converges on a stable
	// document. Queued writes still flush(); mergeMediaAssets stays open
	// for the import barrier's in-flight bindings.
	private closing = false;

	constructor(
		cfg: VedPersistenceConfig,
		private readonly ref: VedProjectRef,
		private readonly key: string,
	) {
		this.client = vedPersistence(cfg);
		this.sessionId = `ved-session-${nextSessionId++}`;
	}

	currentVersion(): number {
		return this.version;
	}

	/** Prime the session: fetch the document once so declared faces and media
	 *  bindings are available BEFORE the editor hydrates (font registration
	 *  must precede every layout/measurement path - HIS v14 closeout).
	 *  loadProject's own get() refetches and sets the latest version. */
	async prepare(): Promise<void> {
		await this.get(this.key);
	}

	/** The document's current media bindings (for seeding the upload
	 *  override's restore map). Valid after prepare()/get(). */
	getMediaAssets(): VedMediaAssetRef[] {
		return this.mediaAssets.map((entry) => ({ ...entry }));
	}

	/** One current binding by document media id, or undefined. */
	getMediaAsset(id: string): VedMediaAssetRef | undefined {
		const entry = this.mediaAssets.find((candidate) => candidate.id === id);
		return entry ? { ...entry } : undefined;
	}

	async get(key: string): Promise<SerializedProject | null> {
		if (key !== this.key) return null;
		if (this.disposed) return Promise.reject(new Error("VED adapter session is disposed"));
		const envelope = await this.client.load(this.ref);
		this.version = envelope.version;
		const { project, mediaAssets, fonts, autoAppendedAssetIds } = splitVedDocument(envelope.document);
		this.autoAppendedAssetIds = autoAppendedAssetIds;
		this.mediaAssets = mediaAssets;
		this.fonts = fonts;
		if (envelope.version === 0) {
			// No row yet: return the shared empty document (full SerializedProject
			// shape) so the editor loads an empty project BOUND TO THIS ENTITY
			// instead of creating a fresh local project (3156 blocker 2). First
			// save materializes version 1 server-side (expectedVersion 0).
			return splitVedDocument(buildEmptyVedDocument({ id: this.key })).project;
		}
		// Bind identity (HIS v5 review point 1): MCP/older rows can carry a
		// stale metadata.id; StorageService.saveProject keys by it, so every
		// loaded project is rebound to THIS entity key before the editor sees it.
		return {
			...project,
			metadata: { ...(project.metadata ?? {}), id: this.key },
		} as SerializedProject;
	}

	set({ key, value }: { key: string; value: SerializedProject }): Promise<void> {
		if (key !== this.key) return Promise.reject(new Error(`Unknown project key: ${key}`));
		if (this.disposed) return Promise.reject(new Error("VED adapter session is disposed"));
		if (this.frozen) return Promise.reject(new VedVersionConflictError(this.version));
		if (this.closing) return Promise.reject(new Error("VED editor is closing - edit admission is frozen"));
		// Serialized per-session queue: each save sees the previous save's
		// settled version; concurrent set() calls can never share an
		// expectedVersion.
		this.queueError = null; // a new explicit save supersedes the previous failure (retry must be closable)
		const run = this.queue.then(() => this.saveNow(value));
		// Capture the first failure: flush() must REJECT with it instead of
		// always resolving (HIS v5 review point 2).
		this.queue = run.catch((e) => {
			this.queueError ??= e;
		});
		return run;
	}

	private async saveNow(value: SerializedProject): Promise<void> {
		if (this.disposed) throw new Error("VED adapter session is disposed"); // queued saves from a torn-down session never write (HIS v6 blocker 6)
		if (this.frozen) throw new VedVersionConflictError(this.version);
		const document = joinVedDocument(value, this.mediaAssets, this.mergedFontFaces(), this.autoAppendedAssetIds);
		try {
			const envelope = await this.client.save(this.ref, document, this.version);
			this.version = envelope.version;
			// Server is authoritative: re-split so server-side ops that changed
			// the media map (intake bridge, MCP) are picked up on the next save.
			const split = splitVedDocument(envelope.document);
			this.mediaAssets = split.mediaAssets;
			this.autoAppendedAssetIds = split.autoAppendedAssetIds;
			this.fonts = split.fonts;
		} catch (e) {
			if (e instanceof VedVersionConflictError) {
				this.frozen = true; // conflict freeze: no further writes from this session
				if (typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("ved-version-conflict", {
							detail: { key: this.key, sessionId: this.sessionId, currentVersion: e.currentVersion },
						}),
					);
				}
			}
			throw e;
		}
	}

	/** The document's declared font faces (exact pinned assets) - the editor
	 *  shell registers these on session open so a reopened document renders
	 *  its families on this surface too. */
	getDeclaredFaces(): DeclaredFontFace[] {
		return this.fonts.map((f) => ({ ...f, assets: [...f.assets] }));
	}

	private mergedFontFaces(): DeclaredFontFace[] {
		const byKey = new Map<string, DeclaredFontFace>();
		for (const f of this.fonts) byKey.set(`${f.family}:${f.weight}:${f.style}`, f);
		for (const f of getDeclaredFontFaces()) byKey.set(`${f.family}:${f.weight}:${f.style}`, f);
		return [...byKey.values()];
	}

	// Intake-bridge merge: the only UI-side path that changes the held media
	// map (wired port inputs -> mediaAssets entries). Server ops remain the
	// authority on save.
	mergeMediaAssets(entries: VedMediaAssetRef[]): void {
		const byId = new Map(this.mediaAssets.map((e) => [e.id, e]));
		for (const e of entries) byId.set(e.id, e);
		this.mediaAssets = [...byId.values()];
	}

	// Media-bin removal (local-upload override): drop bindings by document
	// media id. Element-reference safety is the caller's command layer; the
	// server reducer's media.remove_asset orphan protection still applies to
	// op-driven removals.
	removeMediaAssets(ids: string[]): void {
		const drop = new Set(ids);
		this.mediaAssets = this.mediaAssets.filter((e) => !drop.has(e.id));
	}

	// Await every queued save. Rejects with the first queued failure.
	async flush(): Promise<void> {
		await this.queue;
		if (this.queueError) throw this.queueError;
	}

	dispose(): void {
		this.disposed = true;
	}

	/** Freeze NEW edit admissions at close (HIS arch A rev2). Idempotent;
	 *  flush() and the import barrier's mergeMediaAssets remain live so the
	 *  already-queued state drains to a stable snapshot. */
	beginClose(): void {
		this.closing = true;
	}

	/** Lift the close freeze when a close FAILED and the session is
	 *  re-armed for retry. */
	cancelClose(): void {
		if (!this.disposed && !this.frozen) this.closing = false;
	}

	isFrozen(): boolean {
		return this.frozen;
	}

	isDisposed(): boolean {
		return this.disposed;
	}

	async remove(_key: string): Promise<void> {
		throw new Error("VED entities are deleted server-side, not from the editor");
	}

	async getAll(): Promise<SerializedProject[]> {
		const loaded = await this.get(this.key);
		return loaded ? [loaded] : [];
	}

	async list(): Promise<string[]> {
		return [this.key];
	}

	async clear(): Promise<void> {
		throw new Error("VED entities are deleted server-side, not from the editor");
	}
}

export { VedVersionConflictError };
