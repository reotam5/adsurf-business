import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

export class ToggleClipFilterCommand extends ReducerCommand {
  constructor(private readonly args: { trackId: string; elementId: string; filterId: string }) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "filter.toggle", ...this.args };
  }
}
