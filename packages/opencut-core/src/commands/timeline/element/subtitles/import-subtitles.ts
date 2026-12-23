import { Command, type CommandResult } from "../../../base-command.js";
import { EditorCore } from "../../../../core/index.js";
import { parseSubtitleFile } from "../../../../subtitles/parse.js";
import { buildSubtitleTextElement } from "../../../../subtitles/build-subtitle-text-element.js";
import { AddTrackCommand } from "../../track/add-track.js";
import { InsertElementCommand } from "../insert-element.js";
import { BatchCommand } from "../../../batch-command.js";

/**
 * Imports SRT/ASS subtitle content as a new text track (the fork's own
 * pipeline), wrapped as one Command so MCP and undo/redo cover it.
 */
export class ImportSubtitlesCommand extends Command {
  private inner: BatchCommand | null = null;

  constructor(private readonly args: { content: string; format?: "srt" | "ass" }) {
    super();
  }

  execute(): CommandResult | undefined {
    const editor = EditorCore.getInstance();
    const { captions: cues } = parseSubtitleFile({
      fileName: `captions.${this.args.format ?? "srt"}`,
      input: this.args.content,
    });
    if (cues.length === 0) {
      throw new Error("No subtitle cues parsed from the content");
    }

    // Mirror insertCaptionChunksAsTextTrack but execute the batch
    // directly: the manager records THIS wrapper, and undo delegates to
    // the batch (no double history entries).
    const addTrackCommand = new AddTrackCommand({ type: "text", index: 0 });
    const canvasSize = editor.project.getActive().settings.canvasSize;
    this.inner = new BatchCommand([
      addTrackCommand,
      ...cues.map(
        (caption, index) =>
          new InsertElementCommand({
            placement: { mode: "explicit", trackId: addTrackCommand.getTrackId() },
            element: buildSubtitleTextElement({ index, caption, canvasSize }),
          }),
      ),
    ]);
    return this.inner.execute();
  }

  undo(): void {
    this.inner?.undo();
  }
}
