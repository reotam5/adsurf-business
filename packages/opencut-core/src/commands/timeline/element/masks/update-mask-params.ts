import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";
import type { MaskParamPatch } from "../../../../platform/mask-params.js";
export class UpdateMaskParamsCommand extends ReducerCommand {
  constructor(private readonly args: { trackId: string; elementId: string; maskId: string; patch: MaskParamPatch }) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "mask.update_params", ...this.args };
  }
}
