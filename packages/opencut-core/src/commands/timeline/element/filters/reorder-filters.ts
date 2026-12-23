import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

export class ReorderClipFiltersCommand extends ReducerCommand {
  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      filterId: string;
      newIndex: number;
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "filter.reorder", ...this.args };
  }
}
