/**
 * Original WSOLA (Waveform-Similarity Overlap-Add) time-stretcher.
 *
 * Written from scratch for VED to replace the soundtouchjs dependency
 * (LGPL-2.1, which the project does not ship). The algorithm itself is the
 * classic Verhelst/Roelands formulation:
 *
 *   - The output is built frame by frame at a FIXED synthesis hop Hs, so the
 *     window overlap is constant for both speed-up and slow-down.
 *   - Each frame's natural analysis position advances by Ha = Hs * tempo.
 *   - Around that natural position we search for the offset whose window
 *     best continues the already-synthesized output (maximizes normalized
 *     cross-correlation over the overlap region, computed on the mono mix),
 *     then overlap-add every channel at that shared offset so channels stay
 *     phase-coherent.
 *
 * The search is two-step (coarse stride, then sample-accurate refine) and
 * fully deterministic: the same input always produces the same output,
 * which the headless render path relies on for measurement/render parity.
 */

export interface WsolaParams {
  /** Playback tempo: 2.0 = twice as fast = half the output length. */
  tempo: number;
  /** Analysis/synthesis window length in samples. */
  windowSize?: number;
  /** Maximum search deviation from the natural position, in samples. */
  searchRadius?: number;
  signal?: AbortSignal;
  onCancel?: () => boolean;
}

import { VED_MAX_WSOLA_BYTES } from "../platform/ved-render-bounds.js";

const DEFAULT_WINDOW = 1024;
const DEFAULT_SEARCH_RADIUS = 384;
const COARSE_STRIDE = 4;
const REFINE_RADIUS = 4;

/** Hann window, built once per window size. */
function hannWindow(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (size + 1));
  }

  return w;
}

function monoMix(channels: Float32Array[]): Float32Array {
  const len = channels[0]?.length ?? 0;
  const mix = new Float32Array(len);
  for (const ch of channels) {
    for (let i = 0; i < len; i++) mix[i] += ch[i];
  }

  const inv = 1 / Math.max(1, channels.length);
  for (let i = 0; i < len; i++) mix[i] *= inv;
  return mix;
}

/**
 * Stretch every channel of `channels` (equal length, same sample rate) by
 * `tempo`. Returns one Float32Array per channel of length
 * ceil(inputLength / tempo). Deterministic.
 */
export async function wsolaStretchChannels(
  channels: Float32Array[],
  params: WsolaParams,
): Promise<Float32Array<ArrayBuffer>[]> {
  const inputLength = channels[0]?.length ?? 0;
  const tempo = Math.max(1e-3, params.tempo);
  const checkCancelled = () => {
    params.signal?.throwIfAborted();
    if (params.onCancel?.()) throw new DOMException("Audio stretch cancelled", "AbortError");
  };
  checkCancelled();
  if (!Number.isFinite(params.tempo) || params.tempo <= 0) throw new Error("invalid stretch tempo");
  const outputLength = Math.max(1, Math.ceil(inputLength / tempo));
  // Working-set bound (HIS v13 area 6): input channels + the mono input mix
  // + output channels + norm + mono-out. Extreme slowdowns multiply the
  // output side, so the stretcher fails closed instead of allocating
  // unbounded PCM.
  const wsolaBytes =
    (inputLength * (channels.length + 1) +
      (outputLength + (params.windowSize ?? DEFAULT_WINDOW)) * (channels.length + 2)) *
    4;
  if (wsolaBytes > VED_MAX_WSOLA_BYTES) {
    throw new Error(`audio stretch exceeds the memory bound (${Math.round(wsolaBytes / 1024 / 1024)}MiB needed)`);
  }

  if (inputLength < 2) {
    return channels.map((src) => new Float32Array(outputLength).fill(src[0] ?? 0));
  }

  // Scale the overlap window to short sources. Never change their sample
  // step to tempo: that would resample pitch instead of stretching time.
  const W = Math.max(2, Math.min(params.windowSize ?? DEFAULT_WINDOW, Math.floor(inputLength / 2)));
  const R = Math.min(params.searchRadius ?? DEFAULT_SEARCH_RADIUS, Math.floor(inputLength / 4));

  const Hs = Math.max(1, W >> 1); // fixed synthesis hop: constant 50% overlap
  const Ha = Hs * tempo; // analysis hop follows the tempo
  const window = hannWindow(W);
  const mix = monoMix(channels);
  const overlap = W - Hs;

  const outputs: Float32Array<ArrayBuffer>[] = channels.map(() => new Float32Array(outputLength + W));
  const norm = new Float32Array(outputLength + W); // window sum, for exact reconstruction
  const monoOut = new Float32Array(outputLength + W);

  const frameCount = Math.max(1, Math.ceil(outputLength / Hs));
  let prevOffset = 0; // chosen deviation of the previous frame

  for (let k = 0; k < frameCount; k++) {
    if (k % 8 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      checkCancelled();
    }

    const outPos = k * Hs;
    const naturalIn = k * Ha;
    let best = k === 0 ? 0 : prevOffset; // continuity prior
    let bestScore = -Infinity;

    if (k > 0 && overlap > 0) {
      // Correlate the candidate window's first `overlap` samples with the
      // last `overlap` samples already synthesized before outPos.
      const score = (d: number): number => {
        let num = 0;
        let denA = 0;
        let denB = 0;
        for (let j = 0; j < overlap; j++) {
          const weight = norm[outPos + j];
          const a = weight > 1e-6 ? monoOut[outPos + j] / weight : 0;
          const idx = Math.round(naturalIn) + d + j;
          const b = idx >= 0 && idx < inputLength ? mix[idx] : 0;
          num += a * b;
          denA += a * a;
          denB += b * b;
        }

        const den = Math.sqrt(denA * denB);
        return den > 1e-9 ? num / den : 0;
      };
      // Coarse pass.
      for (let d = -R; d <= R; d += COARSE_STRIDE) {
        const s = score(d);
        if (s > bestScore) {
          bestScore = s;
          best = d;
        }
      }

      // Sample-accurate refine around the coarse winner.
      for (let d = Math.max(-R, best - REFINE_RADIUS); d <= Math.min(R, best + REFINE_RADIUS); d++) {
        const s = score(d);
        if (s > bestScore) {
          bestScore = s;
          best = d;
        }
      }
    }

    prevOffset = best;
    const inStart = Math.max(0, Math.min(inputLength - W, Math.round(naturalIn) + best));
    for (let c = 0; c < channels.length; c++) {
      const src = channels[c];
      const out = outputs[c];
      for (let j = 0; j < W; j++) {
        const idx = inStart + j;
        const s = idx >= 0 && idx < inputLength ? src[idx] : 0;
        out[outPos + j] += s * window[j];
      }
    }

    for (let j = 0; j < W; j++) {
      const idx = inStart + j;
      const s = idx >= 0 && idx < inputLength ? mix[idx] : 0;
      monoOut[outPos + j] += s * window[j];
      norm[outPos + j] += window[j];
    }
  }

  return outputs.map((out) => {
    const trimmed = new Float32Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
      const n = norm[i];
      trimmed[i] = n > 1e-6 ? out[i] / n : out[i];
    }

    return trimmed;
  });
}
