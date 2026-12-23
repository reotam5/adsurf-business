import { Command } from "../../commands/base-command.js";
import type { EditorCore } from "../index.js";
// VED host chrome localization: default scene name through the shared
// i18next default instance (JA key, EN value in apps/web i18n.ts).
import i18n from "i18next";
import type {
  TProject,
  TProjectMetadata,
  TProjectSortKey,
  TProjectSortOption,
  TProjectSettings,
  TTimelineViewState,
} from "../../project/types.js";
import type { ExportOptions, ExportResult, ExportState } from "../../export/index.js";
import { storageService } from "../../services/storage/service.js";
import { toast } from "sonner";
import { generateUUID } from "../../utils/id.js";
import { UpdateProjectSettingsCommand } from "../../commands/project/index.js";
import { DEFAULT_BACKGROUND_COLOR } from "../../background/color.js";
import { DEFAULT_CANVAS_SIZE } from "../../canvas/sizes.js";
import { DEFAULT_FPS } from "../../fps/defaults.js";
import { buildDefaultScene, getProjectDurationFromScenes } from "../../timeline/scenes.js";
import { buildScene } from "../../services/renderer/scene-builder.js";
import { CanvasRenderer } from "../../services/renderer/canvas-renderer.js";
import {
  CURRENT_PROJECT_VERSION,
  migrations,
  runStorageMigrations,
  type MigrationProgress,
} from "../../services/storage/migrations/index.js";
import { loadFonts } from "../../fonts/google-fonts.js";
import { DEFAULTS } from "../../timeline/defaults.js";
import { getElementFontFamilies } from "../../timeline/element-utils.js";
import { getRaisedProjectFpsForImportedMedia } from "../../fps/utils.js";
import type { MediaAsset } from "../../media/types.js";

export interface MigrationState {
  isMigrating: boolean;
  fromVersion: number | null;
  toVersion: number | null;
  projectName: string | null;
}

export class ProjectManager {
  private active: TProject | null = null;

  private settingsPreview: { settings: TProjectSettings; updatedAt: Date } | null = null;

  previewSettings({ settings }: { settings: Partial<TProjectSettings> }): void {
    if (!this.active) return;
    this.settingsPreview ??= {
      settings: structuredClone(this.active.settings),
      updatedAt: new Date(this.active.metadata.updatedAt),
    };
    this.active = { ...this.active, settings: { ...this.active.settings, ...settings } };
    this.notify();
  }

  cancelSettingsPreview(): void {
    if (!this.settingsPreview || !this.active) return;
    this.active = {
      ...this.active,
      settings: this.settingsPreview.settings,
      metadata: { ...this.active.metadata, updatedAt: this.settingsPreview.updatedAt },
    };
    this.settingsPreview = null;
    this.notify();
  }

  commitSettingsPreview({ settings }: { settings: Partial<TProjectSettings> }): Promise<void> {
    this.cancelSettingsPreview();
    return this.updateSettings({ settings });
  }

  private loadGeneration = 0;

  private savedProjects: TProjectMetadata[] = [];

  private isLoading = true;

  private isInitialized = false;

  private invalidProjectIds = new Set<string>();

  private storageMigrationPromise: Promise<void> | null = null;

  private listeners = new Set<() => void>();

  private migrationState: MigrationState = {
    isMigrating: false,
    fromVersion: null,
    toVersion: null,
    projectName: null,
  };

  private exportState: ExportState = {
    isExporting: false,
    progress: 0,
    result: null,
  };

  private exportCancelRequested = false;

  constructor(private editor: EditorCore) {}

  private async ensureStorageMigrations(): Promise<void> {
    if (this.storageMigrationPromise) {
      await this.storageMigrationPromise;
      return;
    }

    this.storageMigrationPromise = (async () => {
      await runStorageMigrations({
        migrations,
        onProgress: (progress: MigrationProgress) => {
          this.migrationState = progress;
          this.notify();
        },
      });
    })();

    await this.storageMigrationPromise;
  }

  async createNewProject({ name }: { name: string }): Promise<string> {
    const mainScene = buildDefaultScene({
      name: i18n.t("メインシーン"),
      isMain: true,
    });
    const newProject: TProject = {
      metadata: {
        id: generateUUID(),
        name,
        duration: getProjectDurationFromScenes({ scenes: [mainScene] }),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      scenes: [mainScene],
      currentSceneId: mainScene.id,
      settings: {
        fps: DEFAULT_FPS,
        canvasSize: DEFAULT_CANVAS_SIZE,
        canvasSizeMode: "preset",
        lastCustomCanvasSize: null,
        originalCanvasSize: null,
        background: {
          type: "color",
          color: DEFAULT_BACKGROUND_COLOR,
        },
      },
      version: CURRENT_PROJECT_VERSION,
    };

    this.active = newProject;
    this.notify();

    this.editor.media.clearAllAssets();
    this.editor.scenes.initializeScenes({
      scenes: newProject.scenes,
      currentSceneId: newProject.currentSceneId,
    });

    try {
      await storageService.saveProject({ project: newProject });
      this.updateMetadata(newProject);

      return newProject.metadata.id;
    } catch (error) {
      toast.error("Failed to save new project");
      throw error;
    }
  }

  // Invalidate every in-flight load: the next loadProject to complete while
  // stale returns without touching global scenes/media (HIS v6 blocker 5).
  cancelLoads(): void {
    this.loadGeneration++;
  }

  async loadProject({ id }: { id: string }): Promise<void> {
    const generation = ++this.loadGeneration;
    if (!this.isInitialized) {
      this.isLoading = true;
      this.notify();
    }

    this.editor.save.pause();
    await this.ensureStorageMigrations();
    // End-to-end cancel (HIS v7 blocker 5): a superseded load must return
    // BEFORE clearing global scenes/media - the clear itself is a mutation
    // the newer session never asked for.
    if (generation !== this.loadGeneration) return;
    // Keep the current scene and media readable while restore awaits storage/fonts.
    // Mounted subscribers require an active scene; initializeScenes below
    // atomically replaces it once the next project is ready. Publishing a
    // transient empty scene set makes undo/redo crash the host error boundary.

    try {
      const result = await storageService.loadProject({ id });
      if (generation !== this.loadGeneration) return; // superseded while loading
      if (!result) {
        throw new Error(`Project with id ${id} not found`);
      }

      const project = result.project;

      await loadFonts({
        families: [
          ...new Set((project.scenes ?? []).flatMap((scene) => getElementFontFamilies({ tracks: scene.tracks }))),
        ],
      });

      if (generation !== this.loadGeneration) return;
      // Storage/layout/font rejection keeps the old scene AND its object
      // URLs readable. Only a ready replacement may clear old media.
      this.editor.media.clearAllAssets();
      this.active = project;
      this.settingsPreview = null;

      if (project.scenes && project.scenes.length > 0) {
        this.editor.scenes.initializeScenes({
          scenes: project.scenes,
          currentSceneId: project.currentSceneId,
        });
      }

      this.notify();

      if (generation !== this.loadGeneration) return;
      // The media manager mutates its asset list internally; gate the
      // application on this generation (HIS v7 blocker 5), not just the
      // code after it.
      await this.editor.media.loadProjectMedia({
        projectId: id,
        shouldApply: () => generation === this.loadGeneration,
      });
      if (generation !== this.loadGeneration) return;

      if (!project.metadata.thumbnail) {
        try {
          const didUpdateThumbnail = await this.updateThumbnailFromTimeline({ generation });
          // Generation re-check AFTER the slow thumbnail render, BEFORE
          // the save it triggers (HIS v8 blocker 7): a newer load
          // during the render must not have this stale thumbnail
          // saved over its project.
          if (didUpdateThumbnail && generation === this.loadGeneration) {
            this.editor.save.markDirty({ force: true });
          }
        } catch (error) {
          console.error("Failed to generate project thumbnail:", error);
        }
      }
    } catch (error) {
      console.error("Failed to load project:", error);
      throw error;
    } finally {
      // A superseded load must not resume saving or flip loading state:
      // the newer load owns those transitions (HIS v7 blocker 5).
      if (generation === this.loadGeneration) {
        this.isLoading = false;
        this.notify();
        this.editor.save.resume();
      }
    }
  }

  // Headless render pages run read-only: with persistence disabled, saves
  // become no-ops instead of throwing against the read-only snapshot adapter
  // (HIS v9 point 8 - the render load path must not attempt persistence).
  private persistenceEnabled = true;

  setPersistenceEnabled({ enabled }: { enabled: boolean }): void {
    this.persistenceEnabled = enabled;
  }

  async saveCurrentProject(): Promise<void> {
    if (!this.active) return;
    if (!this.persistenceEnabled) return;

    try {
      const scenes = this.editor.scenes.getScenes();
      const updatedProject = {
        ...this.getActiveForPersistence(),
        scenes,
        metadata: {
          ...this.active.metadata,
          duration: getProjectDurationFromScenes({ scenes }),
          updatedAt: new Date(),
        },
      };

      await storageService.saveProject({ project: updatedProject });
      // Persist committed settings without erasing the visible preview.
      const previewSettings = this.settingsPreview ? this.active?.settings : null;
      this.active = previewSettings ? { ...updatedProject, settings: previewSettings } : updatedProject;
      this.updateMetadata(updatedProject);
    } catch (error) {
      // RETHROW (HIS v5 review point 2): silently logging a failed save
      // lets close/flush paths report success on a lost edit. Callers
      // (SaveManager drain/flush) propagate it to the session UI.
      console.error("Failed to save project:", error);
      throw error;
    }
  }

  async export({ options }: { options: ExportOptions }): Promise<ExportResult> {
    this.exportCancelRequested = false;
    this.exportState = { isExporting: true, progress: 0, result: null };
    this.notify();

    const result = await this.editor.renderer.exportProject({
      options,
      onProgress: ({ progress }) => {
        this.exportState = { ...this.exportState, progress };
        this.notify();
      },
      onCancel: () => this.exportCancelRequested,
    });

    this.exportState = {
      isExporting: false,
      progress: this.exportState.progress,
      result,
    };
    this.notify();

    return result;
  }

  cancelExport(): void {
    this.exportCancelRequested = true;
  }

  clearExportState(): void {
    this.exportState = { isExporting: false, progress: 0, result: null };
    this.notify();
  }

  getExportState(): ExportState {
    return this.exportState;
  }

  async loadAllProjects(): Promise<void> {
    if (!this.isInitialized) {
      this.isLoading = true;
      this.notify();
    }

    try {
      await this.ensureStorageMigrations();
      try {
        const metadata = await storageService.loadAllProjectsMetadata();
        this.savedProjects = metadata;
        this.notify();
      } catch (error) {
        console.error("Failed to load projects:", error);
      } finally {
        this.isLoading = false;
        this.isInitialized = true;
        this.notify();
      }
    } catch (error) {
      console.error("Failed to run migrations:", error);
      this.isLoading = false;
      this.isInitialized = true;
      this.notify();
    }
  }

  async deleteProjects({ ids }: { ids: string[] }): Promise<void> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return;

    try {
      await Promise.all(
        uniqueIds.map((id) =>
          Promise.all([storageService.deleteProjectMedia({ projectId: id }), storageService.deleteProject({ id })]),
        ),
      );

      const idSet = new Set(uniqueIds);
      this.savedProjects = this.savedProjects.filter((project) => !idSet.has(project.id));

      const shouldClearActive = this.active && idSet.has(this.active.metadata.id);

      if (shouldClearActive) {
        this.active = null;
        this.editor.media.clearAllAssets();
        this.editor.scenes.clearScenes();
      }

      this.notify();
    } catch (error) {
      console.error("Failed to delete projects:", error);
    }
  }

  closeProject(): void {
    this.active = null;
    this.notify();

    this.editor.media.clearAllAssets();
    this.editor.scenes.clearScenes();
  }

  async renameProject({ id, name }: { id: string; name: string }): Promise<void> {
    if (this.active?.metadata.id === id) {
      const editor = this.editor;
      const before = this.active.metadata.name;
      editor.command.execute({
        command: new (class extends Command {
          execute() {
            const project = editor.project.getActive();
            editor.project.setActiveProject({
              project: { ...project, metadata: { ...project.metadata, name, updatedAt: new Date() } },
            });
            editor.save.markDirty();
            return undefined;
          }

          undo() {
            const project = editor.project.getActive();
            editor.project.setActiveProject({
              project: { ...project, metadata: { ...project.metadata, name: before, updatedAt: new Date() } },
            });
            editor.save.markDirty();
          }
        })(),
      });
      await editor.command.settleAction();
      await editor.command.flushAction();
      return;
    }

    try {
      const result = await storageService.loadProject({ id });
      if (!result) {
        toast.error("Project not found", {
          description: "Please try again",
        });
        return;
      }

      const updatedProject: TProject = {
        ...result.project,
        metadata: {
          ...result.project.metadata,
          name,
          updatedAt: new Date(),
        },
      };

      await storageService.saveProject({ project: updatedProject });

      if (this.active?.metadata.id === id) {
        this.active = updatedProject;
        this.notify();
      }

      this.updateMetadata(updatedProject);
    } catch (error) {
      console.error("Failed to rename project:", error);
      toast.error("Failed to rename project", {
        description: error instanceof Error ? error.message : "Please try again",
      });
    }
  }

  async duplicateProjects({ ids }: { ids: string[] }): Promise<string[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return [];

    try {
      const getDuplicateBaseName = ({ name }: { name: string }) => {
        const match = name.match(/^\((\d+)\)\s+(.+)$/);
        const number = match ? Number.parseInt(match[1], 10) : null;
        const baseName = match ? match[2] : name;
        return { baseName, number };
      };

      const loadResults = await Promise.all(
        uniqueIds.map(async (projectId) => {
          const result = await storageService.loadProject({ id: projectId });
          return { projectId, project: result?.project ?? null };
        }),
      );

      const missingProjectIds = loadResults.filter((result) => !result.project).map((result) => result.projectId);

      if (missingProjectIds.length > 0) {
        toast.error(missingProjectIds.length === 1 ? "Project not found" : "Projects not found", {
          description: missingProjectIds.length === 1 ? "Please try again" : "Some projects could not be found",
        });
        throw new Error(`Projects not found: ${missingProjectIds.join(", ")}`);
      }

      const projectsToDuplicate = loadResults.flatMap((result) => (result.project ? [result.project] : []));

      const maxNumberByBaseName = new Map<string, number>();

      for (const project of this.savedProjects) {
        const { baseName, number } = getDuplicateBaseName({
          name: project.name,
        });

        if (number === null) continue;

        const currentMax = maxNumberByBaseName.get(baseName);
        if (currentMax === undefined || number > currentMax) {
          maxNumberByBaseName.set(baseName, number);
        }
      }

      const nextNumberByBaseName = new Map<string, number>();
      for (const [baseName, maxNumber] of maxNumberByBaseName) {
        nextNumberByBaseName.set(baseName, maxNumber + 1);
      }

      const duplicationPlans = projectsToDuplicate.map((project) => {
        const { baseName } = getDuplicateBaseName({
          name: project.metadata.name,
        });
        const nextNumber = nextNumberByBaseName.get(baseName) ?? 1;
        nextNumberByBaseName.set(baseName, nextNumber + 1);

        const newProjectId = generateUUID();
        const newProject: TProject = {
          ...project,
          metadata: {
            ...project.metadata,
            id: newProjectId,
            name: `(${nextNumber}) ${baseName}`,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        };

        return {
          newProjectId,
          newProject,
          sourceProjectId: project.metadata.id,
        };
      });

      await Promise.all(duplicationPlans.map(({ newProject }) => storageService.saveProject({ project: newProject })));

      await Promise.all(
        duplicationPlans.map(async ({ sourceProjectId, newProjectId }) => {
          const sourceMediaAssets = await storageService.loadAllMediaAssets({
            projectId: sourceProjectId,
          });

          await Promise.all(
            sourceMediaAssets.map((mediaAsset) =>
              storageService.saveMediaAsset({
                projectId: newProjectId,
                mediaAsset,
              }),
            ),
          );
        }),
      );

      for (const { newProject } of duplicationPlans) {
        this.updateMetadata(newProject);
      }

      return duplicationPlans.map((plan) => plan.newProjectId);
    } catch (error) {
      console.error("Failed to duplicate projects:", error);
      toast.error("Failed to duplicate projects", {
        description: error instanceof Error ? error.message : "Please try again",
      });
      throw error;
    }
  }

  async updateSettings({
    settings,
    pushHistory = true,
  }: {
    settings: Partial<TProjectSettings>;
    pushHistory?: boolean;
  }): Promise<void> {
    if (!this.active) return;

    const command = new UpdateProjectSettingsCommand(settings);
    if (pushHistory) {
      this.editor.command.execute({ command });
      return;
    }

    command.execute();
  }

  ratchetFpsForImportedMedia({
    importedAssets,
  }: {
    importedAssets: Array<Pick<MediaAsset, "type" | "fps">>;
  }): import("opencut-wasm").FrameRate | null {
    if (!this.active) return null;

    const nextFps = getRaisedProjectFpsForImportedMedia({
      currentFps: this.getActiveForPersistence().settings.fps,
      importedAssets,
    });
    if (nextFps === null) return null;

    new UpdateProjectSettingsCommand({ fps: nextFps }).execute();
    return nextFps;
  }

  async updateThumbnail({ thumbnail }: { thumbnail: string }): Promise<void> {
    if (!this.active) return;

    const updatedProject: TProject = {
      ...this.active,
      metadata: { ...this.active.metadata, thumbnail, updatedAt: new Date() },
    };
    this.active = updatedProject;
    this.notify();
    this.updateMetadata(updatedProject);
    this.editor.save.markDirty();
  }

  async prepareExit(): Promise<void> {
    if (!this.active) return;

    try {
      const didUpdateThumbnail = await this.updateThumbnailFromTimeline();
      if (didUpdateThumbnail) {
        await this.editor.save.flush();
      }
    } catch (error) {
      console.error("Failed to generate project thumbnail on exit:", error);
    }
  }

  getFilteredAndSortedProjects({
    searchQuery,
    sortOption,
  }: {
    searchQuery: string;
    sortOption: TProjectSortOption;
  }): TProjectMetadata[] {
    const filteredProjects = this.savedProjects.filter((project) =>
      project.name.toLowerCase().includes(searchQuery.toLowerCase()),
    );

    const [key, order] = sortOption.split("-") as [TProjectSortKey, "asc" | "desc"];

    const sortedProjects = [...filteredProjects].sort((a, b) => {
      const aValue = a[key];
      const bValue = b[key];

      if (order === "asc") {
        if (aValue < bValue) return -1;
        if (aValue > bValue) return 1;
        return 0;
      }

      if (aValue > bValue) return -1;
      if (aValue < bValue) return 1;
      return 0;
    });

    return sortedProjects;
  }

  isInvalidProjectId({ id }: { id: string }): boolean {
    return this.invalidProjectIds.has(id);
  }

  markProjectIdAsInvalid({ id }: { id: string }): void {
    this.invalidProjectIds.add(id);
    this.notify();
  }

  clearInvalidProjectIds(): void {
    this.invalidProjectIds.clear();
    this.notify();
  }

  /** A persistence snapshot never includes uncommitted visual settings preview.
   * Shared logical capture and autosave must use the same committed context. */
  getActiveForPersistence(): TProject {
    const active = this.getActive();
    return this.settingsPreview ? { ...active, settings: structuredClone(this.settingsPreview.settings) } : active;
  }

  getActive(): TProject {
    if (!this.active) {
      throw new Error("No active project");
    }

    return this.active;
  }

  /**
   * for agents:
   * in most cases, the project is guaranteed to be active, in which getActive() should be used instead.
   * for very rare cases, this function may be used.
   */
  getActiveOrNull(): TProject | null {
    return this.active;
  }

  getTimelineViewState(): TTimelineViewState {
    return this.active?.timelineViewState ?? DEFAULTS.timeline.viewState;
  }

  setTimelineViewState({ viewState }: { viewState: TTimelineViewState }): void {
    if (!this.active) return;
    this.active = {
      ...this.active,
      timelineViewState: viewState ?? undefined,
    };
    this.editor.save.markDirty();
    this.notify();
  }

  getSavedProjects(): TProjectMetadata[] {
    return this.savedProjects;
  }

  getIsLoading(): boolean {
    return this.isLoading;
  }

  getIsInitialized(): boolean {
    return this.isInitialized;
  }

  getMigrationState(): MigrationState {
    return this.migrationState;
  }

  setActiveProject({ project }: { project: TProject }): void {
    this.active = project;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async updateThumbnailFromTimeline({ generation }: { generation?: number } = {}): Promise<boolean> {
    if (!this.active) return false;
    // Captured BEFORE the slow render; re-checked right before the mutation
    // (HIS v9 point 3): a caller-side check after this returns is too late
    // because updateThumbnail below already mutated + saved.
    const captured = generation ?? this.loadGeneration;

    const tracks = this.editor.scenes.getActiveScene().tracks;
    const mediaAssets = this.editor.media.getAssets();
    const duration = this.editor.timeline.getTotalDuration();
    const { canvasSize, background } = this.active.settings;

    const scene = buildScene({
      tracks,
      mediaAssets,
      duration: duration || 1,
      canvasSize,
      background,
    });

    const renderer = new CanvasRenderer({
      width: canvasSize.width,
      height: canvasSize.height,
      fps: this.active.settings.fps,
    });

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = canvasSize.width;
    tempCanvas.height = canvasSize.height;

    await renderer.renderToCanvas({
      node: scene,
      time: 0,
      targetCanvas: tempCanvas,
    });

    const thumbnailDataUrl = tempCanvas.toDataURL("image/png");

    if (captured !== this.loadGeneration) return false; // superseded during the slow render: no mutation
    await this.updateThumbnail({ thumbnail: thumbnailDataUrl });
    return true;
  }

  private updateMetadata(project: TProject): void {
    const index = this.savedProjects.findIndex((p) => p.id === project.metadata.id);

    if (index !== -1) {
      this.savedProjects = this.savedProjects.with(index, project.metadata);
    } else {
      this.savedProjects = [project.metadata, ...this.savedProjects];
    }

    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      fn();
    });
  }
}
