import { AddMaskCommand } from "../commands/timeline/element/masks/add-mask.js";
import { UpdateMaskParamsCommand } from "../commands/timeline/element/masks/update-mask-params.js";
import { ToggleClipFilterCommand } from "../commands/timeline/element/filters/toggle-filter.js";
// Seam: the shared command-op vocabulary (UI = MCP parity core).
//
// Every editor mutation is named here ONCE, mapped to the fork Command
// class that performs it locally. The web UI dispatches ops through this
// registry; the server (app/video-edit + MCP tools) applies the same op
// names against the stored project document with the same semantics.
// No UI-only edit paths: gestures are sugar over these ops.
//
// Status legend:
//   fork    - Command class exists in the OpenCut-classic port (40 classes)
//   build   - op family required by the user's full-feature scope, missing
//             from the fork (transitions, color filters, effects catalog
//             beyond blur); Command classes to be written in this port
//   wrap    - capability exists in the fork but not as a Command
//             (subtitles insert, text editing helpers); thin Command
//             wrappers to be written so undo/redo + MCP cover them
//
// MediaTime payloads are integer ticks (wasm/media-time.ts); ids are the
// fork's track/element ids. All payloads are JSON-serializable.

import type { Command } from "../commands/index.js";

// -- Fork-native command classes -------------------------------------------
import { AddMediaAssetCommand } from "../commands/media/add-media-asset.js";
import { RemoveMediaAssetCommand } from "../commands/media/remove-media-asset.js";
import { UpdateProjectSettingsCommand } from "../commands/project/update-project-settings.js";
import { CreateSceneCommand } from "../commands/scene/create-scene.js";
import { DeleteSceneCommand } from "../commands/scene/delete-scene.js";
import { RenameSceneCommand } from "../commands/scene/rename-scene.js";
import { MoveBookmarkCommand } from "../commands/scene/move-bookmark.js";
import { RemoveBookmarkCommand } from "../commands/scene/remove-bookmark.js";
import { ToggleBookmarkCommand } from "../commands/scene/toggle-bookmark.js";
import { UpdateBookmarkCommand } from "../commands/scene/update-bookmark.js";
import { PasteCommand } from "../commands/timeline/clipboard/paste.js";
import { PasteKeyframesCommand } from "../commands/timeline/clipboard/paste-keyframes.js";
import { DeleteElementsCommand } from "../commands/timeline/element/delete-elements.js";
import { DuplicateElementsCommand } from "../commands/timeline/element/duplicate-elements.js";
import { InsertElementCommand } from "../commands/timeline/element/insert-element.js";
import { MoveElementCommand } from "../commands/timeline/element/move-elements.js";
import { SplitElementsCommand } from "../commands/timeline/element/split-elements.js";
import { ToggleSourceAudioSeparationCommand } from "../commands/timeline/element/toggle-source-audio-separation.js";
import { UpdateElementsCommand } from "../commands/timeline/element/update-elements.js";
import { AddClipEffectCommand } from "../commands/timeline/element/effects/add-effect.js";
import { RemoveClipEffectCommand } from "../commands/timeline/element/effects/remove-effect.js";
import { ReorderClipEffectsCommand } from "../commands/timeline/element/effects/reorder-effect.js";
import { ToggleClipEffectCommand } from "../commands/timeline/element/effects/toggle-effect.js";
import { UpdateClipEffectParamsCommand } from "../commands/timeline/element/effects/update-effect-params.js";
import { RemoveEffectParamKeyframeCommand } from "../commands/timeline/element/keyframes/remove-effect-param-keyframe.js";
import { RemoveKeyframeCommand } from "../commands/timeline/element/keyframes/remove-keyframe.js";
import { RetimeKeyframeCommand } from "../commands/timeline/element/keyframes/retime-keyframe.js";
import { UpdateScalarKeyframeCurveCommand } from "../commands/timeline/element/keyframes/update-scalar-keyframe-curve.js";
import { UpsertEffectParamKeyframeCommand } from "../commands/timeline/element/keyframes/upsert-effect-param-keyframe.js";
import { UpsertKeyframeCommand } from "../commands/timeline/element/keyframes/upsert-keyframe.js";
import { DeleteFreeformPathMaskPointsCommand } from "../commands/timeline/element/masks/delete-custom-mask-points.js";
import { InsertFreeformPathMaskPointCommand } from "../commands/timeline/element/masks/insert-custom-mask-point.js";
import { RemoveMaskCommand } from "../commands/timeline/element/masks/remove-mask.js";
import { ToggleMaskInvertedCommand } from "../commands/timeline/element/masks/toggle-mask-inverted.js";
import { AddTrackCommand } from "../commands/timeline/track/add-track.js";
import { RemoveTrackCommand } from "../commands/timeline/track/remove-track.js";
import { ToggleTrackMuteCommand } from "../commands/timeline/track/toggle-track-mute.js";
import { ToggleTrackVisibilityCommand } from "../commands/timeline/track/toggle-track-visibility.js";
import { AddTransitionCommand } from "../commands/timeline/element/transitions/add-transition.js";
import { UpdateTransitionCommand } from "../commands/timeline/element/transitions/update-transition.js";
import { RemoveTransitionCommand } from "../commands/timeline/element/transitions/remove-transition.js";
import { AddClipFilterCommand } from "../commands/timeline/element/filters/add-filter.js";
import { UpdateClipFilterParamsCommand } from "../commands/timeline/element/filters/update-filter-params.js";
import { RemoveClipFilterCommand } from "../commands/timeline/element/filters/remove-filter.js";
import { ReorderClipFiltersCommand } from "../commands/timeline/element/filters/reorder-filters.js";
import { AddTextElementCommand } from "../commands/timeline/element/text/add-text.js";
import { ImportSubtitlesCommand } from "../commands/timeline/element/subtitles/import-subtitles.js";
import { UpdateSubtitleCueCommand } from "../commands/timeline/element/subtitles/update-cue.js";

export type OpStatus = "fork" | "build" | "wrap";

export type CommandFactory = (payload: Record<string, unknown>) => Command;

export type OpEntry = {
  status: OpStatus;
  // Stable op id used in VedEditOp / MCP payloads, snake_case.
  factory?: CommandFactory;
  note?: string;
};

// The registry. Op ids are the contract; factories are the local execution.
// Ops without a factory yet are declared so the server schema and the UI
// share the full vocabulary from day one (DSN v3 section 7).
export const COMMAND_OPS = {
  // media
  "media.add_asset": { status: "fork", factory: (p) => new AddMediaAssetCommand(p as never) },
  "media.remove_asset": { status: "fork", factory: (p) => new RemoveMediaAssetCommand(p as never) },
  // project
  "project.update_settings": { status: "fork", factory: (p) => new UpdateProjectSettingsCommand(p as never) },
  // scenes
  "scene.create": { status: "fork", factory: (p) => new CreateSceneCommand(p as never) },
  "scene.delete": { status: "fork", factory: (p) => new DeleteSceneCommand(p as never) },
  "scene.rename": { status: "fork", factory: (p) => new RenameSceneCommand(p as never) },
  "scene.move_bookmark": { status: "fork", factory: (p) => new MoveBookmarkCommand(p as never) },
  "scene.remove_bookmark": { status: "fork", factory: (p) => new RemoveBookmarkCommand(p as never) },
  "scene.toggle_bookmark": { status: "fork", factory: (p) => new ToggleBookmarkCommand(p as never) },
  "scene.update_bookmark": { status: "fork", factory: (p) => new UpdateBookmarkCommand(p as never) },
  // clipboard
  "timeline.paste": { status: "fork", factory: (p) => new PasteCommand(p as never) },
  "timeline.paste_keyframes": { status: "fork", factory: (p) => new PasteKeyframesCommand(p as never) },
  // elements (clips)
  "clip.insert": { status: "fork", factory: (p) => new InsertElementCommand(p as never) },
  "clip.move": { status: "fork", factory: (p) => new MoveElementCommand(p as never) },
  "clip.split": { status: "fork", factory: (p) => new SplitElementsCommand(p as never) },
  "clip.delete": { status: "fork", factory: (p) => new DeleteElementsCommand(p as never) },
  "clip.duplicate": { status: "fork", factory: (p) => new DuplicateElementsCommand(p as never) },
  "clip.update": {
    status: "fork",
    factory: (p) => new UpdateElementsCommand(p as never),
    note: "patch covers trim, speed/retime, opacity, volume, fades, text content/style",
  },
  "clip.toggle_source_audio_separation": {
    status: "fork",
    factory: (p) => new ToggleSourceAudioSeparationCommand(p as never),
  },
  // effects (blur exists; catalog grows via build ops below)
  "effect.add": { status: "fork", factory: (p) => new AddClipEffectCommand(p as never) },
  "effect.remove": { status: "fork", factory: (p) => new RemoveClipEffectCommand(p as never) },
  "effect.reorder": { status: "fork", factory: (p) => new ReorderClipEffectsCommand(p as never) },
  "effect.toggle": { status: "fork", factory: (p) => new ToggleClipEffectCommand(p as never) },
  "effect.update_params": { status: "fork", factory: (p) => new UpdateClipEffectParamsCommand(p as never) },
  // keyframes
  "keyframe.upsert": { status: "fork", factory: (p) => new UpsertKeyframeCommand(p as never) },
  "keyframe.remove": { status: "fork", factory: (p) => new RemoveKeyframeCommand(p as never) },
  "keyframe.retime": { status: "fork", factory: (p) => new RetimeKeyframeCommand(p as never) },
  "keyframe.update_curve": { status: "fork", factory: (p) => new UpdateScalarKeyframeCurveCommand(p as never) },
  "keyframe.upsert_effect_param": { status: "fork", factory: (p) => new UpsertEffectParamKeyframeCommand(p as never) },
  "keyframe.remove_effect_param": { status: "fork", factory: (p) => new RemoveEffectParamKeyframeCommand(p as never) },
  // masks
  "mask.add": { status: "build", factory: (p) => new AddMaskCommand(p as never) },
  "mask.update_params": { status: "build", factory: (p) => new UpdateMaskParamsCommand(p as never) },
  "mask.insert_freeform_point": { status: "fork", factory: (p) => new InsertFreeformPathMaskPointCommand(p as never) },
  "mask.delete_freeform_points": {
    status: "fork",
    factory: (p) => new DeleteFreeformPathMaskPointsCommand(p as never),
  },
  "mask.remove": { status: "fork", factory: (p) => new RemoveMaskCommand(p as never) },
  "mask.toggle_inverted": { status: "fork", factory: (p) => new ToggleMaskInvertedCommand(p as never) },
  // tracks
  "track.add": { status: "fork", factory: (p) => new AddTrackCommand(p as never) },
  "track.remove": { status: "fork", factory: (p) => new RemoveTrackCommand(p as never) },
  "track.toggle_mute": { status: "fork", factory: (p) => new ToggleTrackMuteCommand(p as never) },
  "track.toggle_visibility": { status: "fork", factory: (p) => new ToggleTrackVisibilityCommand(p as never) },

  // --- wrap: fork capability newly wrapped as Commands --------------------
  "subtitle.import": {
    status: "wrap",
    factory: (p) => new ImportSubtitlesCommand(p as never),
    note: "wraps the fork's SRT/ASS parse + insert pipeline as one undoable Command",
  },
  "subtitle.update_cue": {
    status: "wrap",
    factory: (p) => new UpdateSubtitleCueCommand(p as never),
    note: "typed cue vocabulary over UpdateElementsCommand",
  },
  "text.add": {
    status: "wrap",
    factory: (p) => new AddTextElementCommand(p as never),
    note: "stable text surface (content/params) over InsertElementCommand",
  },

  // --- build: full-feature scope missing from the fork --------------------
  // transition.*: custom build now implemented in this port (transitionIn on
  // video/image elements, handle-less tail-hold model, renderer blend in
  // resolve.ts, registry in transitions/). Status stays "build" (not
  // upstream) but factories are wired.
  "transition.add": { status: "build", factory: (p) => new AddTransitionCommand(p as never) },
  "transition.update": { status: "build", factory: (p) => new UpdateTransitionCommand(p as never) },
  "transition.remove": { status: "build", factory: (p) => new RemoveTransitionCommand(p as never) },
  // filter.*: custom build now implemented in this port (filters/ module,
  // CSS-filter-chain rasterization in frame-descriptor; the WASM compositor
  // only knows gaussian-blur and rejects unknown shaders). Status stays
  // "build" but factories are wired.
  "filter.add": { status: "build", factory: (p) => new AddClipFilterCommand(p as never) },
  "filter.update_params": { status: "build", factory: (p) => new UpdateClipFilterParamsCommand(p as never) },
  "filter.remove": { status: "build", factory: (p) => new RemoveClipFilterCommand(p as never) },
  "filter.toggle": { status: "build", factory: (p) => new ToggleClipFilterCommand(p as never) },
  "filter.reorder": { status: "build", factory: (p) => new ReorderClipFiltersCommand(p as never) },
} satisfies Record<string, OpEntry>;

export function dispatchOp(
  editor: { commands: { execute: (args: { command: Command }) => Command } },
  op: { command: string; payload: Record<string, unknown> },
): Command {
  const entry = (COMMAND_OPS as Record<string, OpEntry>)[op.command];
  if (!entry) throw new Error(`unknown op: ${op.command}`);
  if (!entry.factory) throw new Error(`op not implemented yet: ${op.command} (${entry.status})`);
  return editor.commands.execute({ command: entry.factory(op.payload) });
}

export const IMPLEMENTED_OPS = Object.entries(COMMAND_OPS)
  .filter(([, e]) => e.factory)
  .map(([id]) => id);

export const DECLARED_OPS = Object.keys(COMMAND_OPS);

// Parity with the canonical vocabulary (platform/op-ids.ts): a registry key
// missing from OP_IDS, or an OP_IDS entry with no registry key, is a compile
// error here - the two can never drift silently.
import type { OpId } from "./op-ids.js";
type _RegistryCoversVocabulary =
  Exclude<OpId, keyof typeof COMMAND_OPS> extends never
    ? true
    : ["op-ids entry has no registry key", Exclude<OpId, keyof typeof COMMAND_OPS>];

type _VocabularyCoversRegistry =
  Exclude<keyof typeof COMMAND_OPS, OpId> extends never
    ? true
    : ["registry key missing from op-ids", Exclude<keyof typeof COMMAND_OPS, OpId>];

const _parityA: _RegistryCoversVocabulary = true;
const _parityB: _VocabularyCoversRegistry = true;

void _parityA;

void _parityB;
