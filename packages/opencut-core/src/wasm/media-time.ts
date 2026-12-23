import {
  lastFrameTime as _lastFrameTime,
  parseTimecode as _parseTimecode,
  roundToFrame as _roundToFrame,
  snappedSeekTime as _snappedSeekTime,
  TICKS_PER_SECOND as _TICKS_PER_SECOND,
  type FrameRate,
  type TimeCodeFormat,
} from "opencut-wasm";

/**
 * The neutral definitions (MediaTime brand, TICKS_PER_SECOND, ZERO_MEDIA_TIME,
 * mediaTime, roundMediaTime, addMediaTime, subMediaTime) live in the pure
 * shared core (platform/time-core.ts) and are re-exported here for compat:
 * the browser barrel and the server share ONE source of tick math. Only the
 * wasm-boundary conversions below stay in this module.
 */
export type { MediaTime } from "../platform/time-core.js";

export {
  TICKS_PER_SECOND,
  ZERO_MEDIA_TIME,
  mediaTime,
  roundMediaTime,
  addMediaTime,
  subMediaTime,
  mediaTimeFromSeconds,
  mediaTimeToSeconds,
} from "../platform/time-core.js";
import { ZERO_MEDIA_TIME as _ZERO } from "../platform/time-core.js";
import type { MediaTime, MediaTime as _MediaTime } from "../platform/time-core.js";

function requireMediaTime({ value, context }: { value: number; context: string }): _MediaTime {
  if (!Number.isInteger(value)) {
    throw new Error(`${context}: expected an integer tick count, got ${value}`);
  }

  return value as _MediaTime;
}

// mediaTimeFromSeconds/mediaTimeToSeconds are re-exported from the shared
// pure core (identical rounding rule to the wasm originals: half away from
// zero) - the value path no longer crosses the wasm boundary anywhere.

export function maxMediaTime({ a, b }: { a: MediaTime; b: MediaTime }): MediaTime {
  return a > b ? a : b;
}

export function minMediaTime({ a, b }: { a: MediaTime; b: MediaTime }): MediaTime {
  return a < b ? a : b;
}

export function clampMediaTime({ time, min, max }: { time: MediaTime; min: MediaTime; max: MediaTime }): MediaTime {
  if (time < min) return min;
  if (time > max) return max;
  return time;
}

export function roundFrameTime({ time, fps }: { time: MediaTime; fps: FrameRate }): MediaTime {
  return requireMediaTime({
    value: _roundToFrame({ time, rate: fps }) ?? time,
    context: "roundFrameTime()",
  });
}

export function roundFrameTicks({ ticks, fps }: { ticks: number; fps: FrameRate }): number {
  return _roundToFrame({ time: ticks, rate: fps }) ?? ticks;
}

export function snapSeekMediaTime({
  time,
  duration,
  fps,
}: {
  time: MediaTime;
  duration: MediaTime;
  fps: FrameRate;
}): MediaTime {
  return requireMediaTime({
    value: _snappedSeekTime({ time, duration, rate: fps }) ?? time,
    context: "snapSeekMediaTime()",
  });
}

export function lastFrameMediaTime({ duration, fps }: { duration: MediaTime; fps: FrameRate }): MediaTime {
  return requireMediaTime({
    value: _lastFrameTime({ duration, rate: fps }) ?? duration,
    context: "lastFrameMediaTime()",
  });
}

export function parseMediaTimecode({
  timeCode,
  format,
  fps,
}: {
  timeCode: string;
  format: TimeCodeFormat;
  fps: FrameRate;
}): MediaTime | null {
  const parsedTime = _parseTimecode({ timeCode, format, rate: fps });
  if (parsedTime == null) {
    return null;
  }

  return requireMediaTime({
    value: parsedTime,
    context: "parseMediaTimecode()",
  });
}
