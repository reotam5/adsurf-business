import { EditorCore } from "../../../core/index.js";
import { Command, type CommandResult } from "../../base-command.js";
import type { SceneTracks } from "../../../timeline/index.js";
import { applyOpToTracks, type DocumentOpInput } from "../../../platform/document-codec.js";

/**
 * Base for commands whose semantics live in the canonical op reducer
 * (platform/document-ops.ts): execute applies the op to the live tracks via
 * the same code path the server's MCP edit uses; undo restores the captured
 * pre-op tracks. Redo re-executes, so subclasses mint any new ids in their
 * constructor and pass them through the op payload (redo must reproduce the
 * same ids, not mint fresh ones).
 */
export abstract class ReducerCommand extends Command {
  private savedState: SceneTracks | null = null;

  protected abstract opPayload(): DocumentOpInput;

  execute(): CommandResult | undefined {
    const editor = EditorCore.getInstance();
    const tracks = editor.scenes.getActiveScene().tracks;
    const next = applyOpToTracks({ tracks, op: this.opPayload() });
    // Capture only after the op succeeded - a rejected op keeps no undo state.
    this.savedState = tracks;
    editor.timeline.updateTracks(next);
    return undefined;
  }

  undo(): void {
    if (this.savedState) {
      EditorCore.getInstance().timeline.updateTracks(this.savedState);
    }
  }
}
