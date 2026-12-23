import type { EditorSelectionPatch } from "../selection/editor-selection.js";
import type { ElementRef } from "../timeline/types.js";

export interface CommandResult {
  selection?: EditorSelectionPatch;
}

export function createElementSelectionResult(selectedElements: ElementRef[]): CommandResult {
  return {
    selection: {
      selectedElements,
      selectedKeyframes: [],
      keyframeSelectionAnchor: null,
      selectedMaskPoints: null,
    },
  };
}

export abstract class Command {
  historyLabel(): string {
    return this.constructor.name.replace(/Command$/, " ").trim() || "Edit";
  }

  isObsolete(): boolean {
    return false;
  }

  settled(): Promise<void> {
    return Promise.resolve();
  }

  abstract execute(): CommandResult | undefined;

  undo(): void {
    throw new Error("Undo not implemented for this command");
  }

  redo(): CommandResult | undefined {
    return this.execute();
  }
}
