import type { MediaTime } from "../../../../wasm/index.js";
import type { ParamValues } from "../../../../params/index.js";
import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

export class UpdateTransitionCommand extends ReducerCommand {
  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      patch: { type?: string; duration?: MediaTime; params?: ParamValues };
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "transition.update", ...this.args };
  }
}
