import type { SnapPoint } from "./snapping/index.js";
import type { MediaTime } from "../wasm/index.js";

export function getPlayheadSnapPoints({
	playheadTime,
}: {
	playheadTime: MediaTime;
}): SnapPoint[] {
	return [{ time: playheadTime, type: "playhead" }];
}
