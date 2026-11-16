import type { EditorCore } from "../index.js";
import type { Command, CommandResult } from "../../commands/index.js";
import type { EditorSelectionSnapshot } from "../../selection/editor-selection.js";
import { applyRippleAdjustments, computeRippleAdjustments } from "../../ripple/index.js";
import type { SceneTracks } from "../../timeline/types.js";

interface CommandHistoryEntry {
	command: Command;
	previousSelection: EditorSelectionSnapshot;
	selectionOverride?: EditorSelectionSnapshot;
}

export class CommandManager {
	public isRippleEnabled = false;
	private history: CommandHistoryEntry[] = [];
	private redoStack: CommandHistoryEntry[] = [];
	private reactors: Array<() => void> = [];

	constructor(private editor: EditorCore) {}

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
		const beforeTracks = this.isRippleEnabled
			? (this.editor.scenes.getActiveSceneOrNull()?.tracks ?? null)
			: null;
		const previousSelection = this.getSelectionSnapshot();
		const result = command.execute();
		this.applyRippleIfEnabled({ beforeTracks });
		const selectionOverride = this.applySelectionOverride(result);
		this.runReactors();
		this.history.push({
			command,
			previousSelection,
			selectionOverride,
		});
		this.redoStack = [];
		return command;
	}

	push({ command }: { command: Command }): void {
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
		if (this.sessionFreeze && !this.sessionFreeze()) return; // frozen: no mutation (HIS v15)
		if (this.history.length === 0) return;
		const entry = this.history.pop();
		entry?.command.undo();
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
		if (this.sessionFreeze && !this.sessionFreeze()) return; // frozen: no mutation (HIS v15)
		if (this.redoStack.length === 0) return;
		const entry = this.redoStack.pop();
		if (!entry) {
			return;
		}

		const beforeTracks = this.isRippleEnabled
			? (this.editor.scenes.getActiveSceneOrNull()?.tracks ?? null)
			: null;
		const previousSelection = this.getSelectionSnapshot();
		const result = entry.command.redo();
		this.applyRippleIfEnabled({ beforeTracks });
		const selectionOverride = this.applySelectionOverride(result);
		this.runReactors();

		this.history.push({
			command: entry.command,
			previousSelection,
			selectionOverride,
		});
	}

	canUndo(): boolean {
		return this.history.length > 0;
	}

	canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	clear(): void {
		this.history = [];
		this.redoStack = [];
	}

	private getSelectionSnapshot(): EditorSelectionSnapshot {
		return this.editor.selection.getSnapshot();
	}

	private applySelectionOverride(
		result: CommandResult | undefined,
	): EditorSelectionSnapshot | undefined {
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

	private applyRippleIfEnabled({
		beforeTracks,
	}: {
		beforeTracks: SceneTracks | null;
	}): void {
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
