// document-codec.ts - bridge between live editor tracks and the canonical
// op reducer (platform/document-ops.ts).
//
// UI command wrappers call applyOpToTracks: serialize active tracks into the
// reducer's document shape, apply the op, merge live audio buffers back, hand
// the result to editor.timeline.updateTracks. The server calls
// applyVideoEditOps on the stored SerializedProject directly. ONE reducer =
// UI edits and MCP edits cannot silently differ.
//
// Pure module: no EditorCore import, safe for both browser and server.
import type { SceneTracks, AudioElement } from "../timeline/types.js";
import { applyVideoEditOps } from "./document-ops.js";

// Same strip rule as services/storage/service.ts stripAudioBuffers: AudioBuffer
// objects are runtime decode state, never serialized into documents.
export function stripAudioBuffers({ tracks }: { tracks: SceneTracks }): SceneTracks {
  return {
    ...tracks,
    audio: tracks.audio.map((track) => ({
      ...track,
      elements: track.elements.map((element) => {
        const { buffer: _buffer, ...rest } = element;
        return rest as AudioElement;
      }),
    })),
  };
}

// The reducer produces new track objects; live AudioBuffers would be lost on
// updateTracks. Re-attach them onto surviving elements (matched by id).
export function mergeAudioBuffers({ original, next }: { original: SceneTracks; next: SceneTracks }): SceneTracks {
  const buffers = new Map<string, AudioBuffer>();
  for (const track of original.audio) {
    for (const el of track.elements) {
      if (el.buffer) buffers.set(el.id, el.buffer);
    }
  }

  return {
    ...next,
    audio: next.audio.map((track) => ({
      ...track,
      elements: track.elements.map((el) => {
        const buffer = buffers.get(el.id);
        return buffer && !el.buffer ? ({ ...el, buffer } as AudioElement) : el;
      }),
    })),
  };
}

export type DocumentOpInput = { op: string } & Record<string, unknown>;

// Apply one canonical op to live tracks. Returns the NEXT tracks (the caller
// keeps the previous tracks as the undo snapshot). Any DocumentOpError
// (invalid/not_found/unsupported_op) propagates before any editor state
// changes, so a rejected op never partially mutates the timeline.
export function applyOpToTracks({ tracks, op }: { tracks: SceneTracks; op: DocumentOpInput }): SceneTracks {
  const stripped = stripAudioBuffers({ tracks });
  const doc = {
    scenes: [
      {
        id: "active",
        name: "",
        isMain: true,
        tracks: stripped,
        bookmarks: [],
      },
    ],
  };
  const next = applyVideoEditOps(doc, [op]) as typeof doc;
  const nextTracks = next.scenes![0].tracks;
  return mergeAudioBuffers({ original: tracks, next: nextTracks });
}
