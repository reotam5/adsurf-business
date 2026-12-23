import { Command as BaseCommand } from "../../commands/base-command.js";
export interface SharedCommandHistory {
  begin(): void;
  complete(command: Command): void;
  settle(): Promise<void>;
  flush(): Promise<void>;
  cancel(): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}
import type { EditorCore } from "../index.js";
import type { Command, CommandResult } from "../../commands/index.js";
import type { EditorSelectionSnapshot } from "../../selection/editor-selection.js";
import { applyRippleAdjustments, computeRippleAdjustments } from "../../ripple/index.js";
import type { SceneTracks } from "../../timeline/types.js";

interface CommandHistoryEntry {
  command: Command;
  previousSelection: EditorSelectionSnapshot;
  selectionOverride?: EditorSelectionSnapshot;
  // Ripple adjustments happen outside Command.execute, so its own undo cannot restore them.
  rippleBefore?: SceneTracks;
  rippleAfter?: SceneTracks;
}

export class CommandManager {
  public isRippleEnabled = false;

  private history: CommandHistoryEntry[] = [];

  private redoStack: CommandHistoryEntry[] = [];

  private reactors: Array<() => void> = [];

  private executionDepth = 0;

  private groupCollector: Command[] | null = null;

  private sharedHistory: SharedCommandHistory | null = null;

  setSharedHistory(history: SharedCommandHistory | null): void {
    this.sharedHistory = history;
    this.clear();
  }

  constructor(private editor: EditorCore) {}

  async settleAction(): Promise<void> {
    await this.sharedHistory?.settle();
  }

  async flushAction(): Promise<void> {
    await this.sharedHistory?.flush();
  }

  /** Session command freeze (HIS v15): while a close drain owns the
   *  document, NEW commands (and undo/redo) must not mutate it - the inert
   *  body only fences mouse/keyboard UI, not pending async actions or
   *  global command entry points. The owning session installs the gate;
   *  a frozen command is refused BEFORE it mutates anything. */
  private sessionFreeze: (() => boolean) | null = null;

  setSessionFreeze({ freeze }: { freeze: (() => boolean) | null }): void {
    this.sessionFreeze = freeze;
  }

  private assertNotFrozen(): void {
    if (this.sessionFreeze && !this.sessionFreeze()) {
      throw new Error("VED session is closing - new commands are frozen");
    }
  }

  /** Session-owned failure rollback (HIS v16 group 7): the close freeze
   *  fences NEW user admission (execute/undo/redo), but a failed import's
   *  rollback MUST still settle - otherwise the close drain serializes a
   *  document with orphaned elements and unrestored FPS. This entry is for
   *  internal rollback commands only; it records no history entry the user
   *  could undo into a closing session's mutation. */
  executeInternal({ command }: { command: Command }): Command {
    const result = command.execute();
    // Selection hygiene matches the public path (a rollback can remove a
    // selected element); ripple and history intentionally do NOT apply.
    this.applySelectionOverride(result);
    this.runReactors();
    return command;
  }

  execute({ command }: { command: Command }): Command {
    this.assertNotFrozen();
    // Nested commands (notably media removal's clip deletion) belong to
    // the OUTER user action. BatchCommand children already execute directly.
    if (this.executionDepth > 0) {
      const collect = this.executionDepth === 1 ? this.groupCollector : null;
      this.executionDepth++;
      try {
        const result = command.execute();
        this.applySelectionOverride(result);
        collect?.push(command);
        return command;
      } finally {
        this.executionDepth--;
      }
    }

    this.editor.project?.cancelSettingsPreview?.();
    this.sharedHistory?.begin();
    const beforeTracks = this.isRippleEnabled ? (this.editor.scenes.getActiveSceneOrNull()?.tracks ?? null) : null;
    const previousSelection = this.getSelectionSnapshot();
    this.executionDepth++;
    try {
      const result = command.execute();
      this.applyRippleIfEnabled({ beforeTracks });
      const selectionOverride = this.applySelectionOverride(result);
      const afterTracks = this.editor.scenes.getActiveSceneOrNull()?.tracks;
      if (!this.sharedHistory)
        this.history.push({
          command,
          previousSelection,
          selectionOverride,
          ...(beforeTracks && afterTracks
            ? { rippleBefore: structuredClone(beforeTracks), rippleAfter: structuredClone(afterTracks) }
            : {}),
        });
      this.redoStack = [];
      this.runReactors();
      if (!this.sharedHistory) void command.settled().catch(() => {});
      this.sharedHistory?.complete(command);
      return command;
    } catch (error) {
      this.sharedHistory?.cancel();
      throw error;
    } finally {
      this.executionDepth--;
    }
  }

  /** A synchronous gesture composition, never an async executionDepth lease.
   * Nested concrete Commands are collected exactly once for local undo;
   * the shared journal sees only this outer settled logical action. */
  executeGroup<T>({ run, label = "Edit group" }: { run: () => T; label?: string }): T {
    const manager = this;
    let result!: T;
    const group = new (class extends BaseCommand {
      historyLabel() {
        return label;
      }

      private children: Command[] = [];

      private failed = false;

      isObsolete() {
        return this.failed;
      }

      async settled() {
        const results = await Promise.allSettled(this.children.map((command) => command.settled()));
        const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failed) {
          const failedMediaIds = new Set(
            this.children
              .filter((command) => command.isObsolete())
              .map((command) => (command as Command & { getAssetId?: () => string }).getAssetId?.())
              .filter(Boolean),
          );
          this.children = this.children.filter(
            (command) =>
              !command.isObsolete() &&
              !failedMediaIds.has((command as Command & { getMediaId?: () => string | undefined }).getMediaId?.()),
          );
          this.failed = this.children.length === 0;
          throw failed.reason;
        }
      }

      execute() {
        const previous = manager.groupCollector;
        this.children = [];
        manager.groupCollector = this.children;
        try {
          result = run();
        } catch (error) {
          // A synchronous placement/admission failure must not leave
          // a partially applied gesture outside the journal. Concrete
          // undo paths retain their captured async persistence fences.
          for (const command of [...this.children].reverse()) command.undo();
          throw error;
        } finally {
          manager.groupCollector = previous;
        }

        return undefined;
      }

      undo() {
        for (const command of [...this.children].reverse()) command.undo();
      }

      redo() {
        for (const command of this.children) command.redo();
        return undefined;
      }
    })();
    this.execute({ command: group });
    return result;
  }

  push({ command }: { command: Command }): void {
    this.assertNotFrozen();
    if (this.executionDepth > 0) return;
    if (this.sharedHistory)
      throw new Error("Use execute for a shared logical action; push cannot capture a settled gesture");
    this.history.push({
      command,
      previousSelection: this.getSelectionSnapshot(),
    });
    this.redoStack = [];
  }

  registerReactor(reactor: () => void): void {
    this.reactors.push(reactor);
  }

  undo(): void {
    while (this.history.at(-1)?.command.isObsolete?.()) this.history.pop();
    if (this.sharedHistory) {
      this.sharedHistory.undo();
      return;
    }

    if (this.sessionFreeze && !this.sessionFreeze()) return; // frozen: no mutation (HIS v15)
    if (this.history.length === 0) return;
    const entry = this.history.pop();
    entry?.command.undo();
    if (entry?.rippleBefore) this.editor.timeline.updateTracks(structuredClone(entry.rippleBefore));
    if (entry) {
      // Only restore selection for commands that explicitly changed it.
      // Commands without selection intent leave selection untouched,
      // preserving any UI-driven selection changes (clicks, box select)
      // that happened between commands. Commands that remove editor-owned
      // selection targets must declare a selection override to clear stale refs.
      if (entry.selectionOverride !== undefined) {
        this.editor.selection.restoreSnapshot({
          snapshot: entry.previousSelection,
        });
      }

      this.redoStack.push(entry);
    }
  }

  redo(): void {
    while (this.redoStack.at(-1)?.command.isObsolete?.()) this.redoStack.pop();
    if (this.sharedHistory) {
      this.sharedHistory.redo();
      return;
    }

    if (this.sessionFreeze && !this.sessionFreeze()) return; // frozen: no mutation (HIS v15)
    if (this.redoStack.length === 0) return;
    const entry = this.redoStack.pop();
    if (!entry) {
      return;
    }

    const beforeTracks = this.isRippleEnabled ? (this.editor.scenes.getActiveSceneOrNull()?.tracks ?? null) : null;
    const previousSelection = this.getSelectionSnapshot();
    this.executionDepth++;
    let result: CommandResult | undefined;
    try {
      result = entry.command.redo();
    } finally {
      this.executionDepth--;
    }

    if (entry.rippleAfter) this.editor.timeline.updateTracks(structuredClone(entry.rippleAfter));
    else this.applyRippleIfEnabled({ beforeTracks });
    const selectionOverride = this.applySelectionOverride(result);
    this.runReactors();

    this.history.push({
      command: entry.command,
      previousSelection,
      selectionOverride,
      rippleBefore: entry.rippleBefore,
      rippleAfter: entry.rippleAfter,
    });
  }

  canUndo(): boolean {
    while (this.history.at(-1)?.command.isObsolete?.()) this.history.pop();
    if (this.sharedHistory) return this.sharedHistory.canUndo();
    return this.history.length > 0;
  }

  canRedo(): boolean {
    while (this.redoStack.at(-1)?.command.isObsolete?.()) this.redoStack.pop();
    if (this.sharedHistory) return this.sharedHistory.canRedo();
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.history = [];
    this.redoStack = [];
  }

  private getSelectionSnapshot(): EditorSelectionSnapshot {
    return this.editor.selection.getSnapshot();
  }

  private applySelectionOverride(result: CommandResult | undefined): EditorSelectionSnapshot | undefined {
    if (!result?.selection) {
      return undefined;
    }

    return this.editor.selection.applySelectionPatch({
      patch: result.selection,
    });
  }

  private runReactors(): void {
    for (const reactor of this.reactors) {
      reactor();
    }
  }

  private applyRippleIfEnabled({ beforeTracks }: { beforeTracks: SceneTracks | null }): void {
    if (!this.isRippleEnabled || !beforeTracks) {
      return;
    }

    const afterTracks = this.editor.scenes.getActiveSceneOrNull()?.tracks;
    if (!afterTracks) {
      return;
    }

    const adjustments = computeRippleAdjustments({
      beforeTracks,
      afterTracks,
    });
    if (adjustments.length === 0) {
      return;
    }

    const tracksWithRipple = applyRippleAdjustments({
      tracks: afterTracks,
      adjustments,
    });
    this.editor.timeline.updateTracks(tracksWithRipple);
  }
}
