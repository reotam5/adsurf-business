import type { ParamValues } from "../../../../params/index.js";
import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

export class UpdateClipFilterParamsCommand extends ReducerCommand {
  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      filterId: string;
      params: ParamValues;
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "filter.update_params", ...this.args };
  }
}
