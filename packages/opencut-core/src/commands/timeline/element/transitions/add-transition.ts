import type { MediaTime } from "../../../../wasm/index.js";
import type { ParamValues } from "../../../../params/index.js";
import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

const mint = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class AddTransitionCommand extends ReducerCommand {
  private readonly id = mint("tr");

  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      type: string;
      duration: MediaTime;
      params?: ParamValues;
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "transition.add", ...this.args, id: this.id };
  }
}
