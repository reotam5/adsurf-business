import { addMediaTime, type MediaTime, ZERO_MEDIA_TIME } from "../wasm/index.js";
import type { SceneTracks } from "./types.js";

export * from "./types.js";

export * from "./drag.js";

export * from "./track-capabilities.js";

export * from "./track-element-update.js";

export * from "./element-utils.js";

export * from "./audio-separation/index.js";

export * from "./zoom-utils.js";

export * from "./ruler-utils.js";

export * from "./pixel-utils.js";

export function calculateTotalDuration({ tracks }: { tracks: SceneTracks }): MediaTime {
  const orderedTracks = [...tracks.overlay, tracks.main, ...tracks.audio];
  if (orderedTracks.length === 0) return ZERO_MEDIA_TIME;

  let maxEnd: MediaTime = ZERO_MEDIA_TIME;
  for (const track of orderedTracks) {
    for (const element of track.elements) {
      const elementEnd = addMediaTime({
        a: element.startTime,
        b: element.duration,
      });
      if (elementEnd > maxEnd) maxEnd = elementEnd;
    }
  }

  return maxEnd;
}
