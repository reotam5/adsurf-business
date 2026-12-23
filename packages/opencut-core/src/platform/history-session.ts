import type { EditorCore } from "../core/index.js";
import type { Command } from "../commands/base-command.js";
import type { SharedCommandHistory } from "../core/managers/commands.js";
import type { EntityProjectsAdapter } from "./entity-projects-adapter.js";
import { storageService } from "../services/storage/service.js";

/** Session-owned logical action bridge. Only the capture/async-media settle
 * window is frozen; already captured actions can save in the background.
 * Failure retains immutable candidates and blocks new mutations until retry. */
export class VedHistorySession implements SharedCommandHistory {
  private capturing = false;

  private navigating = false;

  private disposed = false;

  private needsRestore = false;

  private lastLabel = "Edit";

  private failure: unknown = null;

  private capture: Promise<void> = Promise.resolve();

  constructor(
    private cfg: {
      editor: EditorCore;
      adapter: EntityProjectsAdapter;
      settleMedia: () => Promise<void>;
      restore: () => Promise<void>;
      isLive: () => boolean;
      isAdmitted: () => boolean;
      onState: (blocked: boolean) => void;
      onError: (error: unknown) => void;
    },
  ) {}

  private live() {
    return !this.disposed && this.cfg.isLive();
  }

  isBlocked() {
    return this.capturing || this.navigating || !!this.failure;
  }

  begin(): void {
    if (!this.live() || !this.cfg.isAdmitted() || this.isBlocked())
      throw new Error("Wait for this edit to finish saving or retry the failed save");
    this.cfg.adapter.assertActionAdmission();
    this.capturing = true;
    this.cfg.onState(true);
  }

  private captureCurrent(): void {
    const { editor, adapter } = this.cfg;
    const active = editor.project.getActiveForPersistence();
    const project = { ...active, scenes: editor.scenes.getScenes(), currentSceneId: editor.scenes.getActiveScene().id };
    adapter.captureLogicalAction(storageService.serializeProject({ project }), this.lastLabel);
  }

  complete(command: Command): void {
    this.lastLabel = command.historyLabel();
    this.capture = (async () => {
      try {
        await command.settled();
        await this.cfg.settleMedia();
        if (!this.live()) throw new Error("History session was disposed");
        this.captureCurrent();
      } catch (error) {
        this.failure = error;
        if (this.live()) this.cfg.onError(error);
        throw error;
      } finally {
        this.capturing = false;
        if (this.live()) this.cfg.onState(this.isBlocked());
      }
    })();
    void this.capture
      .then(() => this.cfg.adapter.flushHistory())
      .then(() => {
        if (this.live()) this.cfg.onState(this.isBlocked());
      })
      .catch((error) => {
        this.failure = error;
        if (this.live()) {
          this.cfg.onState(true);
          this.cfg.onError(error);
        }
      });
  }

  settle(): Promise<void> {
    return this.capture;
  }

  cancel(): void {
    this.capturing = false;
    this.cfg.onState(this.isBlocked());
  }

  async flush(): Promise<void> {
    // Capture failures cannot be re-labelled as a successful save. Keep the
    // local document and explicit error/discard surface instead.
    try {
      await this.capture;
    } catch {
      // An explicit retry may follow verified import rollback/dismissal. Recheck
      // the actual media barrier and recapture current state; never swallow it.
      await this.cfg.settleMedia();
      if (!this.live()) throw new Error("History session was disposed");
      this.captureCurrent();
      this.capture = Promise.resolve();
    }

    await this.cfg.adapter.flushHistory();
    if (this.needsRestore) {
      await this.cfg.restore();
      this.needsRestore = false;
    }

    this.failure = null;
    if (this.live()) this.cfg.onState(this.isBlocked());
  }

  private navigate(direction: "undo" | "redo"): void {
    if (!this.live() || !this.cfg.isAdmitted() || this.capturing || this.navigating) return;
    this.navigating = true;
    this.cfg.onState(true);
    void (async () => {
      await this.flush();
      await this.cfg.editor.save.flush();
      await this.cfg.adapter.navigateHistory(direction);
      if (!this.live()) return;
      this.needsRestore = true;
      await this.cfg.restore();
      this.needsRestore = false;
      this.cfg.editor.selection.clearSelection();
    })()
      .catch((error) => {
        this.failure = error;
        if (this.live()) this.cfg.onError(error);
      })
      .finally(() => {
        this.navigating = false;
        if (this.live()) this.cfg.onState(this.isBlocked());
      });
  }

  async remoteAction<T>(run: () => Promise<T>, restore: boolean, forceSave = true): Promise<T> {
    if (!this.live() || !this.cfg.isAdmitted() || this.navigating || this.capturing)
      throw new Error("Wait for the current edit to finish");
    this.navigating = true;
    this.cfg.onState(true);
    try {
      await this.flush();
      if (forceSave) await this.cfg.editor.save.flush();
      else await this.cfg.editor.save.drain();
      await this.cfg.adapter.flush();
      if (!this.live()) throw new Error("Editor session closed");
      const result = await run();
      if (restore && this.live()) {
        this.needsRestore = true;
        await this.cfg.restore();
        this.needsRestore = false;
      }

      return result;
    } catch (error) {
      if (restore && !(error as { safeNoMutation?: boolean })?.safeNoMutation) {
        this.failure = error;
        if (this.live()) this.cfg.onError(error);
      }

      throw error;
    } finally {
      this.navigating = false;
      if (this.live()) this.cfg.onState(this.isBlocked());
    }
  }

  undo() {
    this.navigate("undo");
  }

  redo() {
    this.navigate("redo");
  }

  canUndo() {
    return !this.isBlocked() && (this.cfg.adapter.pendingActionCount() > 0 || this.cfg.adapter.historyState().canUndo);
  }

  canRedo() {
    return !this.isBlocked() && this.cfg.adapter.pendingActionCount() === 0 && this.cfg.adapter.historyState().canRedo;
  }

  dispose() {
    this.disposed = true;
  }
}
