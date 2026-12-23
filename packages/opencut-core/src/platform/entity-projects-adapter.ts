import { PendingLayoutProjection } from "../subtitles/pending-layout-projection.js";
import {
  VedPendingActions,
  VedHistoryBackpressureError,
  type VedHistoryAction,
  type VedHistoryState,
} from "./history-client.js";
import {
  computeDocumentDelta,
  applyFragments,
  canonicalClone,
  MAX_HISTORY_ENVELOPE_BYTES,
} from "./history-fragments.js";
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
import { joinVedDocument, splitVedDocument, type VedMediaAssetRef } from "./project-document.js";
import { getDeclaredFontFaces, type DeclaredFontFace } from "../fonts/bundled-fonts.js";

let nextSessionId = 1;

export class EntityProjectsAdapter implements StorageAdapter<SerializedProject> {
  private readonly client: ReturnType<typeof vedPersistence>;

  private readonly layoutProjection = new PendingLayoutProjection();

  resolvePendingTextLayout(project: SerializedProject, layout: () => Promise<unknown>): Promise<void> {
    return this.layoutProjection.resolve(project, layout);
  }

  readonly sessionId: string;

  private version = 0;

  private history: VedHistoryState = {
    historyHead: 0,
    historyCursor: 0,
    retainedFromSeq: 0,
    canUndo: false,
    canRedo: false,
  };

  private authoritativeDocument: unknown = null;

  private resolvedMedia: NonNullable<import("./persistence-client.js").VedProjectEnvelope["resolvedMedia"]> = {};

  getResolvedMedia() {
    return structuredClone(this.resolvedMedia);
  }

  private logicalDocument: unknown = null;

  private readonly pendingActions = new VedPendingActions();

  private historyRun: Promise<void> | null = null;

  private wireTail: Promise<unknown> = Promise.resolve();

  private withWire<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.wireTail.then(async () => {
      if (this.disposed) throw new Error("VED adapter session is disposed");
      if (this.frozen) throw new VedVersionConflictError(this.version);
      try {
        return await fn();
      } catch (error) {
        // Every mutation lane (logical actions, undo/redo, legacy save) shares
        // this queue. A conflict freezes the session without dropping pending
        // edits; only the owning editor may explicitly reload/discard them.
        if (error instanceof VedVersionConflictError && !this.disposed) {
          this.frozen = true;
          if (typeof window !== "undefined")
            window.dispatchEvent(
              new CustomEvent("ved-version-conflict", {
                detail: { key: this.key, sessionId: this.sessionId, currentVersion: error.currentVersion },
              }),
            );
        }

        throw error;
      }
    });
    this.wireTail = run.catch(() => {});
    return run;
  }

  private attempts = new Map<string, { document: unknown; version: number; head: number }>();

  private historyFailure: unknown = null;

  historyState(): VedHistoryState {
    return { ...this.history };
  }

  pendingActionCount(): number {
    return this.pendingActions.count;
  }

  assertActionAdmission(): void {
    if (this.disposed || this.closing || this.frozen) throw new Error("History session is unavailable");
    if (this.historyFailure) throw new Error("Saving failed. Retry saving before editing further.");
    // Reserve the maximum admitted wire envelope BEFORE mutation. Actual entries
    // normally use less; this conservative check never admits an oversized queue.
    if (!this.pendingActions.canAdmit(MAX_HISTORY_ENVELOPE_BYTES)) throw new VedHistoryBackpressureError();
  }

  private acceptEnvelope(envelope: import("./persistence-client.js").VedProjectEnvelope): void {
    this.version = envelope.version;
    this.authoritativeDocument = canonicalClone(envelope.document);
    if (envelope.resolvedMedia) this.resolvedMedia = structuredClone(envelope.resolvedMedia);
    this.history = {
      historyHead: envelope.historyHead,
      historyCursor: envelope.historyCursor,
      retainedFromSeq: envelope.retainedFromSeq,
      canUndo: envelope.canUndo,
      canRedo: envelope.canRedo,
    };
  }

  composeDocument(value: SerializedProject): unknown {
    return joinVedDocument(value, this.mediaAssets, this.mergedFontFaces(), this.autoAppendedAssetIds);
  }

  captureLogicalAction(value: SerializedProject, label: string): void {
    const document = this.composeDocument(this.layoutProjection.serialize(value, true));
    const afterFragments = computeDocumentDelta(this.logicalDocument ?? this.authoritativeDocument, document);
    if (!afterFragments.length) {
      this.logicalDocument = canonicalClone(document);
      return;
    }

    const action: VedHistoryAction = {
      actionId: crypto.randomUUID(),
      kind: "edit",
      label: label.slice(0, 120) || "Edit",
      afterFragments,
    };
    this.pendingActions.enqueue(action, document);
    this.logicalDocument = canonicalClone(document);
  }

  async flushHistory(): Promise<void> {
    if (this.historyRun) return this.historyRun;
    this.historyFailure = null;
    const run = (async () => {
      while (this.pendingActions.count) {
        if (this.disposed) throw new Error("VED adapter session is disposed");
        const entry = this.pendingActions.peek()!;
        await this.withWire(async () => {
          let attempt = this.attempts.get(entry.action.actionId);
          if (!attempt) {
            const document = applyFragments(this.authoritativeDocument, entry.action.afterFragments) as Record<
              string,
              unknown
            >;
            const view = entry.document as Record<string, unknown>;
            document.currentSceneId = view.currentSceneId;
            if (view.timelineViewState !== undefined)
              document.timelineViewState = canonicalClone(view.timelineViewState);
            attempt = { document, version: this.version, head: this.history.historyHead };
            this.attempts.set(entry.action.actionId, attempt);
          }

          try {
            const result = await this.client.save(this.ref, attempt.document, attempt.version, {
              expectedHistoryHead: attempt.head,
              action: entry.action,
            });
            if (this.disposed) throw new Error("VED adapter session is disposed");
            this.acceptEnvelope(result);
            this.pendingActions.acknowledge(entry.action.actionId);
            this.attempts.delete(entry.action.actionId);
          } catch (error) {
            this.historyFailure = error;
            throw error;
          }
        });
      }
    })();
    this.historyRun = run;
    try {
      await run;
    } finally {
      if (this.historyRun === run) this.historyRun = null;
    }
  }

  async navigateHistory(direction: "undo" | "redo"): Promise<void> {
    await this.flushHistory();
    if (this.disposed || this.frozen) throw new Error("History session is unavailable");
    const envelope = await this.withWire(() =>
      this.client.applyOps(
        this.ref,
        [{ op: `document.${direction}` }],
        this.version,
        undefined,
        undefined,
        this.history.historyHead,
      ),
    );
    this.acceptEnvelope(envelope);
    this.logicalDocument = canonicalClone(envelope.document);
  }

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
    this.acceptEnvelope(envelope);
    this.logicalDocument = canonicalClone(envelope.document);
    const { project, mediaAssets, fonts, autoAppendedAssetIds } = splitVedDocument(envelope.document);
    this.autoAppendedAssetIds = autoAppendedAssetIds;
    this.mediaAssets = mediaAssets;
    this.fonts = fonts;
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
    const ownedValue = this.layoutProjection.serialize(value);
    const run = this.queue.then(() => this.saveNow(ownedValue));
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
    await this.flushHistory();
    const document = joinVedDocument(value, this.mediaAssets, this.mergedFontFaces(), this.autoAppendedAssetIds);
    const envelope = await this.withWire(() =>
      this.client.save(this.ref, document, this.version, { expectedHistoryHead: this.history.historyHead }),
    );
    this.acceptEnvelope(envelope);
    // Server is authoritative: re-split so server-side ops that changed
    // the media map (intake bridge, MCP) are picked up on the next save.
    const split = splitVedDocument(envelope.document);
    this.mediaAssets = split.mediaAssets;
    this.autoAppendedAssetIds = split.autoAppendedAssetIds;
    this.fonts = split.fonts;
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
    await this.flushHistory();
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
