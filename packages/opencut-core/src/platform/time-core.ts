/**
 * platform/time-core.ts - the neutral MediaTime core (pure, NO wasm import).
 *
 * Per the adopted shared-pure-core route (2026-11-15): the exact neutral time
 * definitions live HERE so the browser editor, the headless render page, and
 * the SERVER (document-ops) share ONE source of rounding/tick math. The
 * browser-only wasm barrel (wasm/media-time.ts) re-exports these for compat
 * and adds the wasm-boundary conversions (mediaTimeFromSeconds/ToSeconds);
 * the API must never import the wasm barrel.
 *
 * Semantics are lifted verbatim from wasm/media-time.ts (which mirrors
 * rust/crates/time/src/media_time.rs): TICKS_PER_SECOND = 120_000 (the fork
 * storage migration v22-to-v23 agrees), rounding is half away from zero, and
 * -0 normalises to 0.
 */

/**
 * Integer-tick time. Mirrors `MediaTime(i64)` in `rust/crates/time/src/media_time.rs`.
 *
 * The brand recovers the invariant on the TS side: a `MediaTime` is an
 * integer count of ticks, and the only legal way to construct one from a
 * fractional `number` is `roundMediaTime`.
 *
 * Reading is free — `MediaTime` is assignable to `number`. Writing is gated —
 * a bare `number` is not assignable to `MediaTime`.
 */
export type MediaTime = number & { readonly __mediaTime: unique symbol };

export const TICKS_PER_SECOND = 120_000;

function isMediaTime(value: number): value is MediaTime {
  return Number.isInteger(value);
}

function requireMediaTime({ value, context }: { value: number; context: string }): MediaTime {
  if (!isMediaTime(value)) {
    throw new Error(`${context}: expected an integer tick count, got ${value}`);
  }

  return value;
}

export const ZERO_MEDIA_TIME = requireMediaTime({
  value: 0,
  context: "ZERO_MEDIA_TIME",
});

/**
 * Construct a `MediaTime` from a known-integer tick count. Use `roundMediaTime`
 * when the input may be fractional.
 */
export function mediaTime({ ticks }: { ticks: number }): MediaTime {
  return requireMediaTime({
    value: ticks,
    context: "mediaTime()",
  });
}

/**
 * Project a fractional value onto the integer-tick lattice.
 *
 * Rounds half away from zero (`-1.5 → -2`, `1.5 → 2`) and normalises `-0` to
 * `0`. The away-from-zero rule matches Rust's `.round()` and avoids the
 * `Math.round(-0.5) === -0` quirk that propagates `-0` into stored data.
 */
export function roundMediaTime({ time }: { time: number }): MediaTime {
  const roundedMagnitude = Math.round(Math.abs(time));
  if (roundedMagnitude === 0) {
    return ZERO_MEDIA_TIME;
  }

  return requireMediaTime({
    value: time < 0 ? -roundedMagnitude : roundedMagnitude,
    context: "roundMediaTime()",
  });
}

/**
 * Sum `MediaTime` values. Inputs are integer ticks, so the sum is integer too.
 */
export function addMediaTime({ a, b }: { a: MediaTime; b: MediaTime }): MediaTime {
  return requireMediaTime({
    value: a + b,
    context: "addMediaTime()",
  });
}

export function subMediaTime({ a, b }: { a: MediaTime; b: MediaTime }): MediaTime {
  return requireMediaTime({
    value: a - b,
    context: "subMediaTime()",
  });
}

/**
 * Seconds -> ticks via the shared lattice rounding (half away from zero).
 * Semantically identical to the wasm `mediaTimeFromSeconds` (Rust `.round()`
 * is also half away from zero): ONE rule, no wasm boundary in the API.
 */
export function mediaTimeFromSeconds({ seconds }: { seconds: number }): MediaTime {
  return roundMediaTime({ time: seconds * TICKS_PER_SECOND });
}

/** Ticks -> seconds. Exact inverse on the integer lattice. */
export function mediaTimeToSeconds({ time }: { time: MediaTime }): number {
  return time / TICKS_PER_SECOND;
}
