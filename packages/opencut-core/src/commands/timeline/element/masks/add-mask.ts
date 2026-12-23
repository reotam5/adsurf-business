import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";
import type { MaskType } from "../../../../masks/types.js";
import type { MaskParamPatch } from "../../../../platform/mask-params.js";
import { generateUUID } from "../../../../utils/id.js";
export class AddMaskCommand extends ReducerCommand {
  private readonly maskId = generateUUID();

  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      maskType: MaskType;
      elementSize: { width: number; height: number };
      params?: MaskParamPatch;
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return { op: "mask.add", ...this.args, maskId: this.maskId };
  }
}
