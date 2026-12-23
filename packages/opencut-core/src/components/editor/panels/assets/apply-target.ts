import type { EditorCore } from "../../../../core/index.js";
import type { TimelineElement, TimelineTrack } from "../../../../timeline/index.js";

export interface ClipApplyTarget {
  trackId: string;
  elementId: string;
  track: TimelineTrack;
  element: TimelineElement;
}

/** Resolves the element a clip-scoped panel item (transition, adjustment
 *  filter) attaches to: the first SELECTED element in the active scene that
 *  is a video/image clip. Returns a user-facing reason when nothing
 *  eligible is selected, so the calling view can toast it instead of
 *  throwing the reducer's validation error. */
export function resolveClipApplyTarget({ editor }: { editor: EditorCore }): {
  target: ClipApplyTarget | null;
  reason: string | null;
} {
  const selected = editor.selection.getSelectedElements();
  if (selected.length === 0) {
    return { target: null, reason: "Select a clip on the timeline first." };
  }

  const scene = editor.scenes.getActiveSceneOrNull();
  if (!scene) {
    return { target: null, reason: "No active scene." };
  }

  const tracks: TimelineTrack[] = [scene.tracks.main, ...scene.tracks.overlay, ...scene.tracks.audio];
  for (const ref of selected) {
    const track = tracks.find((t) => t.id === ref.trackId);
    if (!track) continue;
    const element = (track.elements as TimelineElement[]).find((e) => e.id === ref.elementId);
    if (!element) continue;
    if (element.type === "video" || element.type === "image") {
      return {
        target: { trackId: track.id, elementId: element.id, track, element },
        reason: null,
      };
    }
  }

  return {
    target: null,
    reason: "Select a video or image clip - this applies to clips.",
  };
}
