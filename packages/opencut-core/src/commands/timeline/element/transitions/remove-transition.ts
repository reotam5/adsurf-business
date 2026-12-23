import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

export class RemoveTransitionCommand extends ReducerCommand {
  constructor(private readonly args: { trackId: string; elementId: string }) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "transition.remove", ...this.args };
  }
}
