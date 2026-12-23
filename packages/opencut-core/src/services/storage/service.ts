import type { TProject, TProjectMetadata } from "../../project/types.js";
import { getProjectDurationFromScenes } from "../../timeline/scenes.js";
import type { MediaAsset } from "../../media/types.js";
import { IndexedDBAdapter } from "./indexeddb-adapter.js";
import type { StorageAdapter } from "./types.js";
import { OPFSAdapter } from "./opfs-adapter.js";
import {
  type StorageCapacityCheckResult,
  StorageQuotaExceededError,
  evaluateStorageCapacity,
  isStorageQuotaExceededError,
  readStorageQuotaStatus,
} from "./quota.js";
import type { MediaAssetData, StorageConfig, SerializedProject, SerializedScene } from "./types.js";
import type { SavedSoundsData, SavedSound, SoundEffect } from "../../sounds/types.js";
import { migrations, runStorageMigrations } from "./migrations/index.js";
import type { Bookmark, SceneTracks, TScene } from "../../timeline/index.js";
import { roundMediaTime } from "../../wasm/index.js";

function normalizeBookmarks({ raw }: { raw: unknown }): Bookmark[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item): Bookmark | null => {
      if (typeof item === "number") {
        return { time: roundMediaTime({ time: item }) };
      }

      const obj = item as Record<string, unknown>;
      if (typeof obj !== "object" || obj === null || typeof obj.time !== "number") {
        return null;
      }

      return {
        time: roundMediaTime({ time: obj.time }),
        ...(typeof obj.note === "string" && { note: obj.note }),
        ...(typeof obj.color === "string" && { color: obj.color }),
        ...(typeof obj.duration === "number" && {
          duration: roundMediaTime({ time: obj.duration }),
        }),
      };
    })
    .filter((b): b is Bookmark => b !== null);
}

/** VED seam: while a VED editor session is open, media-bin imports must
 *  become DURABLE OWNED AdSurf assets (POST /api/studio/uploads) bound into
 *  the server document's mediaAssets map - never browser-only IndexedDB/OPFS
 *  copies that vanish off-device. The host installs this override with the
 *  entity adapter and clears it on teardown. */
export interface MediaPersistenceOverride {
  saveMediaAsset(args: { projectId: string; mediaAsset: MediaAsset }): Promise<void>;
  loadAllMediaAssets(args: { projectId: string }): Promise<MediaAsset[]>;
  deleteMediaAsset(args: { projectId: string; id: string }): Promise<void>;
}

/** VED seam (issue #5 parity): while a VED editor session is open, saved
 *  (favorite) sounds persist SERVER-SIDE per account - never browser-only
 *  IndexedDB rows that vanish off-device and that MCP cannot reach. The host
 *  installs this override with the same session scope as the media override
 *  and clears it on teardown. The override talks to the host API; catalog
 *  metadata/provenance stays server-derived (never client-stored). */
export interface SavedSoundsPersistenceOverride {
  loadSavedSounds(): Promise<SavedSoundsData>;
  saveSoundEffect(args: { soundEffect: SoundEffect }): Promise<void>;
  removeSavedSound(args: { soundId: number }): Promise<void>;
  clearSavedSounds(): Promise<void>;
}

/** Thrown when AdSurf requires the account-scoped backend but no live
 *  session is attached (before install, after teardown, or a disposed
 *  handle). There is NO silent fallback to the device-local collection:
 *  local favorites are a separate browser-owned set (see
 *  loadLocalSavedSounds), never an implicit stand-in for an account's. */
export class SavedSoundsUnavailableError extends Error {
  constructor() {
    super("Saved sounds are unavailable - no account session is attached.");
    this.name = "SavedSoundsUnavailableError";
  }
}

/** Thrown to a caller whose response landed after its session was released
 *  or replaced, so a stale async load/toggle can never overwrite a later
 *  session's state. */
export class SavedSoundsStaleSessionError extends Error {
  constructor() {
    super("Saved sounds session changed while the request was in flight.");
    this.name = "SavedSoundsStaleSessionError";
  }
}

/** Owned session handle: release() clears the installed override ONLY when
 *  this exact handle is still current, so teardown of one session can never
 *  null another live session's override. */
export interface SavedSoundsSessionHandle {
  readonly id: number;
  readonly accountId: string;
}

interface SavedSoundsSessionRecord {
  handle: SavedSoundsSessionHandle;
  override: SavedSoundsPersistenceOverride;
  accountLabel: string;
  disposed: boolean;
}

class StorageService {
  // VED seam: the host swaps in an entity-backed projects adapter while a
  // VED editor session is open; media/sounds stay local.
  private projectsAdapter: StorageAdapter<SerializedProject>;

  private mediaPersistenceOverride: MediaPersistenceOverride | null = null;

  private defaultProjectsAdapter!: StorageAdapter<SerializedProject>;

  private savedSoundsAdapter: IndexedDBAdapter<SavedSoundsData>;

  private savedSoundsSession: SavedSoundsSessionRecord | null = null;

  // Sticky: once a host declares the account backend, the local IndexedDB
  // collection is never used implicitly again in this app lifetime.
  private savedSoundsBackendRequired = false;

  private nextSavedSoundsSessionId = 1;

  private config: StorageConfig;

  private migrationsPromise: Promise<void> | null = null;

  constructor() {
    this.config = {
      projectsDb: "video-editor-projects",
      mediaDb: "video-editor-media",
      savedSoundsDb: "video-editor-saved-sounds",
      version: 1,
    };

    this.defaultProjectsAdapter = new IndexedDBAdapter<SerializedProject>({
      dbName: this.config.projectsDb,
      storeName: "projects",
      version: this.config.version,
    });
    this.projectsAdapter = this.defaultProjectsAdapter;

    this.savedSoundsAdapter = new IndexedDBAdapter<SavedSoundsData>({
      dbName: this.config.savedSoundsDb,
      storeName: "saved-sounds",
      version: this.config.version,
    });
  }

  // VED seam: swap the projects adapter (entity session) or restore local.
  // Migrations are a local-store concern; they are skipped while an entity
  // adapter is active (the server entity is already current-shape).
  setProjectsAdapter(adapter: StorageAdapter<SerializedProject> | null): void {
    this.projectsAdapter = adapter ?? this.defaultProjectsAdapter;
  }

  // VED seam: swap media persistence to the server-asset binding path (or
  // restore the local stores with null). Same session scope as
  // setProjectsAdapter; the two are always paired by the host shell.
  setMediaPersistenceOverride({ override }: { override: MediaPersistenceOverride | null }): void {
    this.mediaPersistenceOverride = override;
  }

  /** The CURRENTLY installed override (HIS arch A): commands capture this
   *  at execute() time so a later undo/delete targets the session that
   *  handled the save - never whichever global override happens to be
   *  installed when the late call lands. */
  getMediaPersistenceOverride(): MediaPersistenceOverride | null {
    return this.mediaPersistenceOverride;
  }

  /** VED seam: declare (idempotently) that this host persists saved sounds
   *  per account on the server. From this point, calling a saved-sounds
   *  method with no live session rejects SavedSoundsUnavailableError instead
   *  of silently reading/writing the browser-local collection. */
  requireSavedSoundsBackend(): void {
    this.savedSoundsBackendRequired = true;
  }

  /** VED seam: install the account-scoped server session (last-wins: any
   *  previous record is disposed). Returns the owned handle for teardown.
   *  VED editor sessions are already a serialized singleton
   *  (claimVedEditorSession + vedSessionChain), so last-wins plus the
   *  handle-checked release below covers the multi-editor lifecycle without
   *  a refcount: a stale teardown finds its handle superseded and no-ops. */
  acquireSavedSoundsSession({
    override,
    accountId,
    accountLabel,
  }: {
    override: SavedSoundsPersistenceOverride;
    accountId: string;
    accountLabel: string;
  }): SavedSoundsSessionHandle {
    this.savedSoundsBackendRequired = true;
    if (this.savedSoundsSession) this.savedSoundsSession.disposed = true;
    const handle: SavedSoundsSessionHandle = {
      id: this.nextSavedSoundsSessionId++,
      accountId,
    };
    this.savedSoundsSession = { handle, override, accountLabel, disposed: false };
    return handle;
  }

  /** Release the session OWNED by this handle. No-op when a newer session
   *  already replaced it - never nulls another live session's override. */
  releaseSavedSoundsSession(handle: SavedSoundsSessionHandle): void {
    const current = this.savedSoundsSession;
    if (!current || current.handle.id !== handle.id) return;
    current.disposed = true;
    this.savedSoundsSession = null;
  }

  /** Current backend state for honest UI (account label for the import
   *  review, explicit unavailable, or standalone-local). */
  getSavedSoundsBackendInfo():
    { kind: "account"; accountId: string; accountLabel: string } | { kind: "local" } | { kind: "unavailable" } {
    const session = this.savedSoundsSession;
    if (session && !session.disposed) {
      return {
        kind: "account",
        accountId: session.handle.accountId,
        accountLabel: session.accountLabel,
      };
    }

    return this.savedSoundsBackendRequired ? { kind: "unavailable" } : { kind: "local" };
  }

  /** Route one call through the CURRENT session with generation fencing:
   *  the call is issued only while the record is live, and its result is
   *  rejected (SavedSoundsStaleSessionError) when the session was released
   *  or replaced mid-flight - late responses are ignored and a disposed
   *  session admits no new writes. Returns null when no live session
   *  exists. */
  private withSavedSoundsSession<T>(call: (override: SavedSoundsPersistenceOverride) => Promise<T>): Promise<T> | null {
    const record = this.savedSoundsSession;
    if (!record || record.disposed) return null;
    let result: Promise<T>;
    try {
      result = call(record.override);
    } catch (error) {
      return Promise.reject(error);
    }

    return result.then((value) => {
      if (this.savedSoundsSession !== record || record.disposed) {
        throw new SavedSoundsStaleSessionError();
      }

      return value;
    });
  }

  private async ensureMigrations(): Promise<void> {
    if (this.projectsAdapter !== this.defaultProjectsAdapter) return;
    if (this.migrationsPromise) {
      await this.migrationsPromise;
      return;
    }

    this.migrationsPromise = runStorageMigrations({ migrations }).then(() => undefined);
    await this.migrationsPromise;
  }

  private getProjectMediaAdapters({ projectId }: { projectId: string }) {
    const mediaMetadataAdapter = new IndexedDBAdapter<MediaAssetData>({
      dbName: `${this.config.mediaDb}-${projectId}`,
      storeName: "media-metadata",
      version: this.config.version,
    });

    const mediaAssetsAdapter = new OPFSAdapter(`media-files-${projectId}`);

    return { mediaMetadataAdapter, mediaAssetsAdapter };
  }

  async canStoreFile({ size }: { size: number }): Promise<StorageCapacityCheckResult> {
    const quotaStatus = await readStorageQuotaStatus();
    return evaluateStorageCapacity({
      requiredBytes: size,
      quotaStatus,
    });
  }

  isQuotaExceededError({ error }: { error: unknown }): boolean {
    return isStorageQuotaExceededError({ error });
  }

  private stripAudioBuffers({ tracks }: { tracks: SceneTracks }): SceneTracks {
    return {
      ...tracks,
      audio: tracks.audio.map((track) => ({
        ...track,
        elements: track.elements.map((element) => {
          const { buffer: _buffer, ...rest } = element;
          return rest;
        }),
      })),
    };
  }

  serializeProject({ project }: { project: TProject }): SerializedProject {
    const duration = project.metadata.duration ?? getProjectDurationFromScenes({ scenes: project.scenes });
    const serializedScenes: SerializedScene[] = project.scenes.map((scene) => ({
      id: scene.id,
      name: scene.name,
      isMain: scene.isMain,
      tracks: this.stripAudioBuffers({ tracks: scene.tracks }),
      bookmarks: scene.bookmarks,
      createdAt: scene.createdAt.toISOString(),
      updatedAt: scene.updatedAt.toISOString(),
    }));

    const serializedProject: SerializedProject = {
      metadata: {
        id: project.metadata.id,
        name: project.metadata.name,
        thumbnail: project.metadata.thumbnail,
        duration,
        createdAt: project.metadata.createdAt.toISOString(),
        updatedAt: project.metadata.updatedAt.toISOString(),
      },
      scenes: serializedScenes,
      currentSceneId: project.currentSceneId,
      settings: project.settings,
      version: project.version,
      timelineViewState: project.timelineViewState,
    };

    return serializedProject;
  }

  async saveProject({ project }: { project: TProject }): Promise<void> {
    await this.projectsAdapter.set({ key: project.metadata.id, value: this.serializeProject({ project }) });
  }

  async loadProject({ id }: { id: string }): Promise<{ project: TProject } | null> {
    await this.ensureMigrations();
    const serializedProject = await this.projectsAdapter.get(id);

    if (!serializedProject) return null;

    if (
      typeof serializedProject !== "object" ||
      serializedProject === null ||
      typeof serializedProject.metadata !== "object" ||
      serializedProject.metadata === null
    ) {
      console.warn("[storage] Skipping malformed project entry (missing metadata):", { id, entry: serializedProject });
      return null;
    }

    const scenes =
      serializedProject.scenes?.map((scene) => ({
        id: scene.id,
        name: scene.name,
        isMain: scene.isMain,
        tracks: scene.tracks,
        bookmarks: normalizeBookmarks({ raw: scene.bookmarks }),
        createdAt: new Date(scene.createdAt),
        updatedAt: new Date(scene.updatedAt),
      })) ?? [];

    const project: TProject = {
      metadata: {
        id: serializedProject.metadata.id,
        name: serializedProject.metadata.name,
        thumbnail: serializedProject.metadata.thumbnail,
        duration: roundMediaTime({
          time: serializedProject.metadata.duration ?? getProjectDurationFromScenes({ scenes }),
        }),
        createdAt: new Date(serializedProject.metadata.createdAt),
        updatedAt: new Date(serializedProject.metadata.updatedAt),
      },
      scenes,
      currentSceneId: serializedProject.currentSceneId || "",
      settings: serializedProject.settings,
      version: serializedProject.version,
      timelineViewState: serializedProject.timelineViewState,
    };

    return { project };
  }

  async loadAllProjects(): Promise<TProject[]> {
    const projectIds = await this.projectsAdapter.list();
    const projects: TProject[] = [];

    for (const id of projectIds) {
      const result = await this.loadProject({ id });
      if (result?.project) {
        projects.push(result.project);
      }
    }

    return projects.sort((a, b) => b.metadata.updatedAt.getTime() - a.metadata.updatedAt.getTime());
  }

  async loadAllProjectsMetadata(): Promise<TProjectMetadata[]> {
    await this.ensureMigrations();
    const serializedProjects = await this.projectsAdapter.getAll();

    const metadata: TProjectMetadata[] = [];
    for (const serializedProject of serializedProjects) {
      if (
        typeof serializedProject !== "object" ||
        serializedProject === null ||
        typeof serializedProject.metadata !== "object" ||
        serializedProject.metadata === null
      ) {
        console.warn("[storage] Skipping malformed project entry (missing metadata):", serializedProject);
        continue;
      }

      metadata.push({
        id: serializedProject.metadata.id,
        name: serializedProject.metadata.name,
        thumbnail: serializedProject.metadata.thumbnail,
        duration: roundMediaTime({
          time:
            serializedProject.metadata.duration ??
            getProjectDurationFromScenes({
              scenes: (serializedProject.scenes ?? []) as unknown as TScene[],
            }),
        }),
        createdAt: new Date(serializedProject.metadata.createdAt),
        updatedAt: new Date(serializedProject.metadata.updatedAt),
      });
    }

    return metadata.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async deleteProject({ id }: { id: string }): Promise<void> {
    await this.projectsAdapter.remove(id);
  }

  async saveMediaAsset({ projectId, mediaAsset }: { projectId: string; mediaAsset: MediaAsset }): Promise<void> {
    if (this.mediaPersistenceOverride) {
      return this.mediaPersistenceOverride.saveMediaAsset({ projectId, mediaAsset });
    }

    const { mediaMetadataAdapter, mediaAssetsAdapter } = this.getProjectMediaAdapters({ projectId });

    const metadata: MediaAssetData = {
      id: mediaAsset.id,
      name: mediaAsset.name,
      type: mediaAsset.type,
      size: mediaAsset.file.size,
      lastModified: mediaAsset.file.lastModified,
      width: mediaAsset.width,
      height: mediaAsset.height,
      duration: mediaAsset.duration,
      thumbnailUrl: mediaAsset.thumbnailUrl,
      ephemeral: mediaAsset.ephemeral,
    };

    try {
      await mediaAssetsAdapter.set({
        key: mediaAsset.id,
        value: mediaAsset.file,
      });
      await mediaMetadataAdapter.set({
        key: mediaAsset.id,
        value: metadata,
      });
    } catch (error) {
      try {
        await mediaAssetsAdapter.remove(mediaAsset.id);
      } catch {
        // Ignore cleanup failures so the original storage error is preserved.
      }

      if (this.isQuotaExceededError({ error })) {
        throw new StorageQuotaExceededError({
          requiredBytes: mediaAsset.file.size,
        });
      }

      throw error;
    }
  }

  async loadMediaAsset({ projectId, id }: { projectId: string; id: string }): Promise<MediaAsset | null> {
    const { mediaMetadataAdapter, mediaAssetsAdapter } = this.getProjectMediaAdapters({ projectId });

    const [file, metadata] = await Promise.all([mediaAssetsAdapter.get(id), mediaMetadataAdapter.get(id)]);

    if (!file || !metadata) return null;

    let url: string;
    if (metadata.type === "image" && (!file.type || file.type === "")) {
      try {
        const text = await file.text();
        if (text.trim().startsWith("<svg")) {
          const svgBlob = new Blob([text], { type: "image/svg+xml" });
          url = URL.createObjectURL(svgBlob);
        } else {
          url = URL.createObjectURL(file);
        }
      } catch {
        url = URL.createObjectURL(file);
      }
    } else {
      url = URL.createObjectURL(file);
    }

    return {
      id: metadata.id,
      name: metadata.name,
      type: metadata.type,
      file,
      url,
      width: metadata.width,
      height: metadata.height,
      duration: metadata.duration,
      thumbnailUrl: metadata.thumbnailUrl,
      ephemeral: metadata.ephemeral,
    };
  }

  async loadAllMediaAssets({ projectId }: { projectId: string }): Promise<MediaAsset[]> {
    if (this.mediaPersistenceOverride) {
      return this.mediaPersistenceOverride.loadAllMediaAssets({ projectId });
    }

    const { mediaMetadataAdapter } = this.getProjectMediaAdapters({
      projectId,
    });

    const mediaIds = await mediaMetadataAdapter.list();
    const mediaItems: MediaAsset[] = [];

    for (const id of mediaIds) {
      const item = await this.loadMediaAsset({ projectId, id });
      if (item) {
        mediaItems.push(item);
      }
    }

    return mediaItems;
  }

  async deleteMediaAsset({ projectId, id }: { projectId: string; id: string }): Promise<void> {
    if (this.mediaPersistenceOverride) {
      return this.mediaPersistenceOverride.deleteMediaAsset({ projectId, id });
    }

    const { mediaMetadataAdapter, mediaAssetsAdapter } = this.getProjectMediaAdapters({ projectId });

    await Promise.all([mediaAssetsAdapter.remove(id), mediaMetadataAdapter.remove(id)]);
  }

  async deleteProjectMedia({ projectId }: { projectId: string }): Promise<void> {
    const { mediaMetadataAdapter, mediaAssetsAdapter } = this.getProjectMediaAdapters({ projectId });

    await Promise.all([mediaMetadataAdapter.clear(), mediaAssetsAdapter.clear()]);
  }

  async clearAllData(): Promise<void> {
    await this.projectsAdapter.clear();
    // project-specific media and timelines cleaned up when projects are deleted
  }

  async getStorageInfo(): Promise<{
    projects: number;
    isOPFSSupported: boolean;
    isIndexedDBSupported: boolean;
  }> {
    const projectIds = await this.projectsAdapter.list();

    return {
      projects: projectIds.length,
      isOPFSSupported: this.isOPFSSupported(),
      isIndexedDBSupported: this.isIndexedDBSupported(),
    };
  }

  async getProjectStorageInfo({ projectId }: { projectId: string }): Promise<{
    mediaItems: number;
  }> {
    const { mediaMetadataAdapter } = this.getProjectMediaAdapters({
      projectId,
    });

    const mediaIds = await mediaMetadataAdapter.list();

    return {
      mediaItems: mediaIds.length,
    };
  }

  /** The BROWSER-LOCAL collection, read directly from IndexedDB regardless
   *  of any account session. Used by the explicit "Saved on this browser"
   *  review section only; account sessions never fall back to this. */
  async loadLocalSavedSounds(): Promise<SavedSoundsData> {
    try {
      const savedSoundsData = await this.savedSoundsAdapter.get("user-sounds");
      return (
        savedSoundsData || {
          sounds: [],
          lastModified: new Date().toISOString(),
        }
      );
    } catch (error) {
      console.error("Failed to load saved sounds:", error);
      return { sounds: [], lastModified: new Date().toISOString() };
    }
  }

  async loadSavedSounds(): Promise<SavedSoundsData> {
    const viaSession = this.withSavedSoundsSession((override) => override.loadSavedSounds());
    if (viaSession) return viaSession;
    if (this.savedSoundsBackendRequired) {
      throw new SavedSoundsUnavailableError();
    }

    return this.loadLocalSavedSounds();
  }

  async saveSoundEffect({ soundEffect }: { soundEffect: SoundEffect }): Promise<void> {
    const viaSession = this.withSavedSoundsSession((override) => override.saveSoundEffect({ soundEffect }));
    if (viaSession) return viaSession;
    if (this.savedSoundsBackendRequired) {
      throw new SavedSoundsUnavailableError();
    }

    try {
      const currentData = await this.loadLocalSavedSounds();

      if (currentData.sounds.some((sound) => sound.id === soundEffect.id)) {
        return; // Already saved
      }

      const savedSound: SavedSound = {
        id: soundEffect.id,
        name: soundEffect.name,
        username: soundEffect.username,
        previewUrl: soundEffect.previewUrl,
        downloadUrl: soundEffect.downloadUrl,
        duration: soundEffect.duration,
        tags: soundEffect.tags,
        license: soundEffect.license,
        savedAt: new Date().toISOString(),
      };

      const updatedData: SavedSoundsData = {
        sounds: [...currentData.sounds, savedSound],
        lastModified: new Date().toISOString(),
      };

      await this.savedSoundsAdapter.set({
        key: "user-sounds",
        value: updatedData,
      });
    } catch (error) {
      console.error("Failed to save sound effect:", error);
      throw error;
    }
  }

  async removeSavedSound({ soundId }: { soundId: number }): Promise<void> {
    const viaSession = this.withSavedSoundsSession((override) => override.removeSavedSound({ soundId }));
    if (viaSession) return viaSession;
    if (this.savedSoundsBackendRequired) {
      throw new SavedSoundsUnavailableError();
    }

    try {
      const currentData = await this.loadLocalSavedSounds();

      const updatedData: SavedSoundsData = {
        sounds: currentData.sounds.filter((sound) => sound.id !== soundId),
        lastModified: new Date().toISOString(),
      };

      await this.savedSoundsAdapter.set({
        key: "user-sounds",
        value: updatedData,
      });
    } catch (error) {
      console.error("Failed to remove saved sound:", error);
      throw error;
    }
  }

  async isSoundSaved({ soundId }: { soundId: number }): Promise<boolean> {
    try {
      const currentData = await this.loadSavedSounds();
      return currentData.sounds.some((sound) => sound.id === soundId);
    } catch (error) {
      console.error("Failed to check if sound is saved:", error);
      return false;
    }
  }

  async clearSavedSounds(): Promise<void> {
    const viaSession = this.withSavedSoundsSession((override) => override.clearSavedSounds());
    if (viaSession) return viaSession;
    if (this.savedSoundsBackendRequired) {
      throw new SavedSoundsUnavailableError();
    }

    try {
      await this.savedSoundsAdapter.remove("user-sounds");
    } catch (error) {
      console.error("Failed to clear saved sounds:", error);
      throw error;
    }
  }

  isOPFSSupported(): boolean {
    return OPFSAdapter.isSupported();
  }

  isIndexedDBSupported(): boolean {
    return "indexedDB" in window;
  }

  isFullySupported(): boolean {
    return this.isIndexedDBSupported() && this.isOPFSSupported();
  }
}

export const storageService = new StorageService();

export { StorageService };
