export { applyPlacement } from "./apply.js";

export { canElementGoOnTrack, validateElementTrackCompatibility } from "./compatibility.js";

export { getDefaultInsertIndexForTrack, getHighestInsertIndexForTrack } from "./insert-index.js";

export { MAIN_TRACK_NAME, enforceMainTrackStart, getEarliestMainTrackElement } from "./main-track.js";

export { resolveTrackPlacement } from "./resolve.js";

export { buildEmptyTrack } from "./track-factory.js";

export type { PlacementResult, PlacementStrategy, PlacementSubject, PlacementTimeSpan } from "./types.js";
