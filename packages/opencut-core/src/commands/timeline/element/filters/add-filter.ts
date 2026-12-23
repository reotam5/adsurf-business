import type { ParamValues } from "../../../../params/index.js";
import { ReducerCommand } from "../reducer-command.js";
import type { DocumentOpInput } from "../../../../platform/document-codec.js";

const mint = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class AddClipFilterCommand extends ReducerCommand {
  private readonly filterId = mint("flt");

  constructor(
    private readonly args: {
      trackId: string;
      elementId: string;
      filterType: string;
      params?: ParamValues;
    },
  ) {
    super();
  }

  protected opPayload(): DocumentOpInput {
    return {
      op: "filter.add",
      trackId: this.args.trackId,
      elementId: this.args.elementId,
      type: this.args.filterType,
      params: this.args.params,
      filterId: this.filterId,
    };
  }
}
