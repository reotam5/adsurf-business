import { wsolaStretchChannels } from "./wsola.js";
import { clampRetimeRate, shouldMaintainPitch } from "./rate.js";
import { VED_MAX_WSOLA_BYTES } from "../platform/ved-render-bounds.js";

/** Shared lifetime audio budget (HIS arch E). Structural interface so the
 *  media/audio working set can be threaded in without an import cycle. */
export interface VedAudioLifetimeBudget {
  charge(args: { bytes: number; label: string }): void;
  uncharge(args: { bytes: number }): void;
}
import type { RetimeConfig } from "../timeline/index.js";
import { getSourceTimeAtClipTime } from "./resolve.js";

const RATE_EPSILON = 1e-6;

function sampleLinear({ channelData, position }: { channelData: Float32Array; position: number }): number {
  if (position <= 0) {
    return channelData[0] ?? 0;
  }

  const lower = Math.floor(position);
  const upper = Math.min(channelData.length - 1, lower + 1);
  if (lower >= channelData.length) {
    return 0;
  }

  const fraction = position - lower;
  return channelData[lower] * (1 - fraction) + channelData[upper] * fraction;
}

function buildResampledBuffer({
  audioContext,
  sourceBuffer,
  trimStart,
  clipDuration,
  targetSampleRate,
  retime,
  budget,
}: {
  audioContext: BaseAudioContext;
  sourceBuffer: AudioBuffer;
  trimStart: number;
  clipDuration: number;
  targetSampleRate: number;
  retime?: RetimeConfig;
  /** Shared lifetime budget: the resample output is admitted BEFORE it
   *  is allocated (HIS v19: the non-pitch branch previously allocated
   *  its output unadmitted). Transient admission only - the caller
   *  charges the RETAINED buffer separately. */
  budget?: VedAudioLifetimeBudget;
}): AudioBuffer {
  const outputLength = Math.max(1, Math.ceil(clipDuration * targetSampleRate));
  const numChannels = Math.max(1, Math.min(2, sourceBuffer.numberOfChannels));
  const outputBytes = outputLength * numChannels * 4;
  budget?.charge({ bytes: outputBytes, label: "audio resample output" });
  try {
    const outputBuffer = audioContext.createBuffer(numChannels, outputLength, targetSampleRate);

    for (let channel = 0; channel < numChannels; channel++) {
      const sourceData = sourceBuffer.getChannelData(Math.min(channel, sourceBuffer.numberOfChannels - 1));
      const outputData = outputBuffer.getChannelData(channel);

      for (let i = 0; i < outputLength; i++) {
        const clipTime = i / targetSampleRate;
        const sourceTime = trimStart + getSourceTimeAtClipTime({ clipTime, retime });
        outputData[i] = sampleLinear({
          channelData: sourceData,
          position: sourceTime * sourceBuffer.sampleRate,
        });
      }
    }

    return outputBuffer;
  } finally {
    budget?.uncharge({ bytes: outputBytes }); // filled; caller charges the retained buffer
  }
}

async function buildPitchPreservedBuffer({
  sourceBuffer,
  trimStart,
  clipDuration,
  rate,
  targetSampleRate,
  signal,
  onCancel,
  budget,
}: {
  signal?: AbortSignal;
  onCancel?: () => boolean;
  sourceBuffer: AudioBuffer;
  trimStart: number;
  clipDuration: number;
  rate: number;
  targetSampleRate: number;
  /** Shared lifetime budget (HIS arch E): the retime working set charges
   *  the SAME aggregate as decoded clips and the mix output. */
  budget?: VedAudioLifetimeBudget;
}): Promise<AudioBuffer> {
  const nativeSampleRate = sourceBuffer.sampleRate;
  const sourceDuration = clipDuration * rate;
  const startSample = Math.max(0, Math.floor(trimStart * nativeSampleRate));
  const numSourceSamples = Math.max(1, Math.ceil(sourceDuration * nativeSampleRate));
  const available = Math.max(0, sourceBuffer.length - startSample);
  const actualSamples = Math.max(1, Math.min(numSourceSamples, available));
  const numChannels = Math.max(1, Math.min(2, sourceBuffer.numberOfChannels));

  // Resample to targetSampleRate first so the stretcher works on raw
  // channel data at the output rate (the source buffer's native rate
  // differs).
  const resampledLength = Math.max(1, Math.ceil(sourceDuration * targetSampleRate));
  // Whole-path pre-flight (HIS v13 area 6): the resample output, native
  // staging buffer, per-channel input copies AND the WSOLA peak (input +
  // mono mix + output + norm + mono-out) are all charged BEFORE any of
  // them is allocated - the stretcher's own check ran only after these
  // copies existed.
  const stretchOutputLength = Math.max(1, Math.ceil(resampledLength / Math.max(1e-3, rate)));
  const preflightBytes =
    (resampledLength * numChannels + // OfflineAudioContext result
      actualSamples * numChannels + // native staging buffer
      resampledLength * numChannels + // input channel copies
      resampledLength * (numChannels + 1) + // WSOLA input + mono mix
      (stretchOutputLength + 4096) * (numChannels + 2)) * // WSOLA out + norm + mono-out
    4;
  if (preflightBytes > VED_MAX_WSOLA_BYTES) {
    throw new Error(`audio retime exceeds the memory bound (${Math.round(preflightBytes / 1024 / 1024)}MiB needed)`);
  }

  // Charge the WHOLE working set to the shared lifetime budget BEFORE any
  // allocation; released when the call settles (retained output stays
  // charged by the caller's own accounting).
  budget?.charge({ bytes: preflightBytes, label: "audio retime working set" });
  try {
    const resampleCtx = new OfflineAudioContext(numChannels, resampledLength, targetSampleRate);
    const nativeBuffer = resampleCtx.createBuffer(numChannels, actualSamples, nativeSampleRate);

    for (let ch = 0; ch < numChannels; ch++) {
      const src = sourceBuffer.getChannelData(Math.min(ch, sourceBuffer.numberOfChannels - 1));
      nativeBuffer.copyToChannel(src.subarray(startSample, startSample + actualSamples), ch);
    }

    const resampleSourceNode = resampleCtx.createBufferSource();
    resampleSourceNode.buffer = nativeBuffer;
    resampleSourceNode.connect(resampleCtx.destination);
    resampleSourceNode.start(0);
    const resampledBuffer = await resampleCtx.startRendering();

    // Pitch-preserved stretch via the in-tree WSOLA stretcher (wsola.ts):
    // deterministic, channel-coherent, no external dependency.
    const outputSamples = Math.max(1, Math.ceil(clipDuration * targetSampleRate));
    const inputChannels: Float32Array<ArrayBuffer>[] = [];
    for (let ch = 0; ch < numChannels; ch++) {
      // Copy into a fresh ArrayBuffer-backed view (AudioBuffer channels are
      // typed ArrayBufferLike under TS 5.7+ generics).
      inputChannels.push(new Float32Array(resampledBuffer.getChannelData(ch)));
    }

    const stretched = await wsolaStretchChannels(inputChannels, { tempo: rate, signal, onCancel });
    const outputBuffer = resampleCtx.createBuffer(numChannels, outputSamples, targetSampleRate);
    for (let ch = 0; ch < numChannels; ch++) {
      const data = stretched[ch];
      // wsola output is exactly ceil(input/tempo) == outputSamples; guard the
      // off-by-one rounding case without loosening the ArrayBuffer typing.
      outputBuffer.copyToChannel(data.length > outputSamples ? data.subarray(0, outputSamples) : data, ch);
    }

    return outputBuffer;
  } finally {
    budget?.uncharge({ bytes: preflightBytes }); // transient working set, settled
  }
}

export async function renderRetimedBuffer({
  audioContext,
  sourceBuffer,
  trimStart,
  clipDuration,
  retime,
  maintainPitch = false,
  signal,
  onCancel,
  budget,
}: {
  audioContext: BaseAudioContext;
  sourceBuffer: AudioBuffer;
  trimStart: number;
  clipDuration: number;
  retime?: RetimeConfig;
  maintainPitch?: boolean;
  signal?: AbortSignal;
  onCancel?: () => boolean;
  budget?: VedAudioLifetimeBudget;
}): Promise<AudioBuffer> {
  const targetSampleRate = audioContext.sampleRate;
  const rate = clampRetimeRate({ rate: retime?.rate ?? 1 });
  const usePitchPreservation = shouldMaintainPitch({ rate, maintainPitch }) && Math.abs(rate - 1) > RATE_EPSILON;

  if (usePitchPreservation) {
    return buildPitchPreservedBuffer({
      sourceBuffer,
      trimStart,
      clipDuration,
      rate,
      targetSampleRate,
      signal,
      onCancel,
      budget,
    });
  }

  return buildResampledBuffer({
    audioContext,
    sourceBuffer,
    trimStart,
    clipDuration,
    targetSampleRate,
    retime,
    budget,
  });
}
