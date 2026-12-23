import { Command, type CommandResult } from "../../../base-command.js";
import { UpdateElementsCommand } from "../update-elements.js";
import type { MediaTime } from "../../../../wasm/index.js";

/**
 * Edits one subtitle cue: content and/or timing. Cues are text elements on
 * the subtitle track, so this is a typed alias over UpdateElementsCommand -
 * kept as its own op so MCP callers get a stable cue vocabulary with the
 * SRT/ASS round-trip staying clean.
 */
export class UpdateSubtitleCueCommand extends Command {
  private inner: UpdateElementsCommand;

  constructor(args: {
    trackId: string;
    elementId: string;
    content?: string;
    startTime?: MediaTime;
    duration?: MediaTime;
  }) {
    super();
    this.inner = new UpdateElementsCommand({
      updates: [
        {
          trackId: args.trackId,
          elementId: args.elementId,
          patch: {
            ...(args.startTime !== undefined ? { startTime: args.startTime } : {}),
            ...(args.duration !== undefined ? { duration: args.duration } : {}),
            ...(args.content !== undefined ? { params: { content: args.content } } : {}),
          },
        },
      ],
    });
  }

  execute(): CommandResult | undefined {
    return this.inner.execute();
  }

  undo(): void {
    this.inner.undo();
  }
}
