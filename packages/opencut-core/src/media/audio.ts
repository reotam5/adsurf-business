import type { AudioElement, VideoElement, LibraryAudioElement, RetimeConfig, SceneTracks } from "../timeline/index.js";
import { shouldMaintainPitch } from "../retime/rate.js";
import type { MediaAsset } from "./types.js";
import { applyAudioMasteringToBuffer } from "./audio-mastering.js";
import type { AudioCapableElement } from "../timeline/audio-state.js";
import { hasAnimatedVolume, isElementMuted, resolveEffectiveAudioGain } from "../timeline/audio-state.js";
import { doesElementHaveEnabledAudio } from "../timeline/audio-separation/index.js";
import { canElementHaveAudio, hasMediaId } from "../timeline/element-utils.js";
import { canTrackHaveAudio } from "../timeline/index.js";
import { mediaSupportsAudio } from "./media-utils.js";
import { getSourceTimeAtClipTime, renderRetimedBuffer } from "../retime/index.js";
import { VED_MAX_DECODED_AUDIO_BYTES, VED_MAX_TOTAL_DECODED_AUDIO_BYTES } from "../platform/ved-render-bounds.js";

/** Decoded-PCM budget breach (HIS v12 area 6). Distinct type so the
 *  catch-and-skip decode paths RE-THROW it: exceeding the memory bound
 *  fails the render, it never silently drops the clip's audio. */
export class AudioMemoryBoundError extends Error {}

function assertDecodedBudget({
  samples,
  channels,
  sampleRate,
  label,
}: {
  samples: number;
  channels: number;
  sampleRate: number;
  label: string;
}): void {
  void sampleRate;
  const bytes = samples * channels * 4;
  if (bytes > VED_MAX_DECODED_AUDIO_BYTES) {
    throw new AudioMemoryBoundError(
      `${label} decodes to ${Math.round(bytes / 1024 / 1024)}MiB PCM, over the per-clip bound`,
    );
  }
}

/** Reserved working-set budget (HIS v13 area 6): EVERY decode path reserves
 *  its estimated peak BEFORE any fetch/allocation/decode, reservations are
 *  cumulative against the aggregate bound, and bounded concurrency caps the
 *  in-flight peak. A reservation is released on completion/failure; the
 *  surviving decoded buffers stay charged until the caller releases them.
 *  Estimates use the SOURCE duration (a short clip referencing a long
 *  source decodes the whole source), never the trimmed timeline duration. */
export class AudioWorkingSet {
  private reserved = 0;

  private charged = 0;

  reserve({ bytes, label }: { bytes: number; label: string }): void {
    if (this.reserved + this.charged + bytes > VED_MAX_TOTAL_DECODED_AUDIO_BYTES) {
      throw new AudioMemoryBoundError(
        `timeline audio working set exceeds the aggregate bound before decode (${Math.round((this.reserved + this.charged + bytes) / 1024 / 1024)}MiB reserved/charged, adding ${Math.round(bytes / 1024 / 1024)}MiB for ${label})`,
      );
    }

    this.reserved += bytes;
  }

  /** Direct charge for NON-decode working set (HIS arch E): the mix
   *  output buffer, retime working copies and the mastering copy all
   *  live in the SAME lifetime budget as decoded clips. */
  charge({ bytes, label }: { bytes: number; label: string }): void {
    if (this.reserved + this.charged + bytes > VED_MAX_TOTAL_DECODED_AUDIO_BYTES) {
      throw new AudioMemoryBoundError(
        `timeline audio lifetime budget exceeded (${label} needs ${Math.round(bytes / 1024 / 1024)}MiB)`,
      );
    }

    this.charged += bytes;
  }

  /** Drop a direct charge whose buffer is no longer referenced. */
  uncharge({ bytes }: { bytes: number }): void {
    this.charged = Math.max(0, this.charged - bytes);
  }

  /** Decode finished: drop the peak estimate, charge the REAL decoded
   *  bytes that stay alive in the returned buffer list. The check counts
   *  the reservations that REMAIN in flight (HIS v15: charging only
   *  charged+actual ignored concurrent reservations). */
  settle({ reservedBytes, actualBytes, label }: { reservedBytes: number; actualBytes: number; label: string }): void {
    const remainingReserved = Math.max(0, this.reserved - reservedBytes);
    if (remainingReserved + this.charged + actualBytes > VED_MAX_TOTAL_DECODED_AUDIO_BYTES) {
      throw new AudioMemoryBoundError(`decoded timeline audio exceeded the aggregate memory bound (${label})`);
    }

    this.reserved = remainingReserved;
    this.charged += actualBytes;
  }

  /** Reservation replacement (HIS v15): once the container probe returns
   *  REAL channels/rate/duration, the estimate reservation is replaced by
   *  the measured peak (compressed source + native/copy/resample peaks,
   *  all channels) BEFORE the corresponding allocations. */
  replaceReservation({ oldBytes, newBytes, label }: { oldBytes: number; newBytes: number; label: string }): void {
    const nextReserved = Math.max(0, this.reserved - oldBytes) + newBytes;
    if (nextReserved + this.charged > VED_MAX_TOTAL_DECODED_AUDIO_BYTES) {
      throw new AudioMemoryBoundError(
        `timeline audio working set exceeds the aggregate bound after probing ${label} (measured peak ${Math.round(newBytes / 1024 / 1024)}MiB)`,
      );
    }

    this.reserved = nextReserved;
  }

  release({ bytes }: { bytes: number }): void {
    this.reserved = Math.max(0, this.reserved - bytes);
  }
}

/** Peak multipliers over the decoded PCM size, per decode path: the video
 *  path holds the streamed chunk accumulation, the channel-copy
 *  Float32Arrays, the native AudioBuffer and the resampled output at once;
 *  the pure-audio path holds the compressed ArrayBuffer read, the decoded
 *  buffer and the slice copy. */
const VIDEO_DECODE_PEAK_MULTIPLIER = 4;
const AUDIO_DECODE_PEAK_MULTIPLIER = 3;
/** At most this many decodes allocate concurrently (Promise.all over every
 *  clip could multiply the per-clip bound by the clip count). */
const DECODE_CONCURRENCY = 2;

/** Decoder-INTERNAL allocations (demuxer windows, codec frames,
 *  OfflineAudioContext's internal rendering buffers) cannot be limited or
 *  measured by this consumer - there is no API to cap what mediabunny or
 *  an OfflineAudioContext allocates internally. The enforced policy is:
 *  (1) every allocation THIS code controls (retained stream chunks,
 *      channel copies, the native AudioBuffer, the resampled output) is
 *      covered by a reservation admitted BEFORE the allocation happens;
 *  (2) the per-clip decoded bound is checked before each streamed chunk
 *      is retained, and again before the resampled output is created;
 *  (3) a BOUNDED reserved allowance - one additional native-size PCM
 *      working set, capped per clip - is held for decoder-internal growth
 *      so the aggregate budget sees it. The allowance is an admission
 *      reservation only; no claim is made that decoder internals are
 *      hard-limited to it. */
const DECODER_INTERNAL_MARGIN_CAP = 64 * 1024 * 1024;
const decoderMarginFor = (nativePCM: number): number => Math.min(nativePCM, DECODER_INTERNAL_MARGIN_CAP);

/** Estimated decoded PCM bytes for ONE candidate. SOURCE duration wins; an
 *  unknown duration reserves the full per-clip bound (fail-safe, never an
 *  under-reservation). */
function estimateCandidatePcm({
  element,
  mediaAsset,
  sampleRate,
}: {
  element: AudioCapableElement;
  mediaAsset: MediaAsset | null | undefined;
  sampleRate: number;
}): number {
  const sourceSeconds =
    typeof mediaAsset?.duration === "number" && Number.isFinite(mediaAsset.duration) && mediaAsset.duration > 0
      ? mediaAsset.duration
      : null;
  if (sourceSeconds === null) {
    // Unknown duration (HIS v15): do NOT pre-reserve a full per-clip PCM
    // bound guess - that failed every unknown/library asset before its
    // probe could run. Reserve the COMPRESSED source size only; the
    // probe-then-replace step in the decode path reserves the measured
    // peak before any PCM allocation.
    return Math.max(1, mediaAsset?.file?.size ?? 0);
  }

  return Math.ceil(sourceSeconds * sampleRate) * MAX_AUDIO_CHANNELS * 4;
}

/** Bounded-concurrency runner with failure/cancellation semantics (HIS
 *  arch E): the FIRST failure or a cancellation stops NEW decode tasks
 *  from starting, ACTIVE tasks are awaited to settle, and only then the
 *  first failure (or a cancel outcome) is delivered. */
async function runBounded<T>(
  tasks: Array<() => Promise<T>>,
  { shouldStop }: { shouldStop?: () => boolean } = {},
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  let firstFailure: unknown = null;
  const worker = async (): Promise<void> => {
    while (firstFailure === null && !(shouldStop?.() ?? false) && next < tasks.length) {
      const i = next++;
      try {
        results[i] = await tasks[i]();
      } catch (error) {
        firstFailure ??= error; // stop dispatching; in-flight settles below
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DECODE_CONCURRENCY, tasks.length) }, worker));
  if (firstFailure !== null) throw firstFailure;
  return results;
}
import { Input, ALL_FORMATS, BlobSource, AudioBufferSink } from "mediabunny";
import { TICKS_PER_SECOND } from "../wasm/index.js";
import { computeRmsBuckets, type SampleBucket } from "./waveform-summary.js";

const MAX_AUDIO_CHANNELS = 2;
const EXPORT_SAMPLE_RATE = 44100;

export interface CollectedAudioElement {
  timelineElement: AudioCapableElement;
  buffer: AudioBuffer;
  startTime: number;
  duration: number;
  trimStart: number;
  trimEnd: number;
  volume: number;
  muted: boolean;
  retime?: RetimeConfig;
}

export function createAudioContext({
  sampleRate,
}: {
  sampleRate?: number;
} = {}): AudioContext {
  const AudioContextConstructor =
    window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  return new AudioContextConstructor(sampleRate ? { sampleRate } : undefined);
}

export interface DecodedAudio {
  samples: Float32Array;
  sampleRate: number;
}

export async function decodeAudioToFloat32({
  audioBlob,
  sampleRate,
}: {
  audioBlob: Blob;
  sampleRate?: number;
}): Promise<DecodedAudio> {
  const audioContext = createAudioContext({ sampleRate });
  const arrayBuffer = await audioBlob.arrayBuffer();
  const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

  // mix down to mono
  const numChannels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  const samples = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let channel = 0; channel < numChannels; channel++) {
      sum += audioBuffer.getChannelData(channel)[i];
    }

    samples[i] = sum / numChannels;
  }

  return { samples, sampleRate: audioBuffer.sampleRate };
}

/** Bounded fetch body read (HIS v15: response.blob() was an UNBOUNDED
 *  read before the native probe). Content-Length is checked when present
 *  and the streamed body is counted chunk by chunk; an over-cap body is
 *  refused, never accumulated. */
async function boundedResponseBlob({
  response,
  maxBytes,
  label,
  onReceived,
  onCancel,
}: {
  response: Response;
  maxBytes: number;
  label: string;
  /** Charged as chunks arrive (HIS v16 group 6): the compressed fetch
   *  accumulation is real memory the shared budget must see BEFORE it
   *  exists in full, not after the blob completes. */
  onReceived?: (totalReceivedBytes: number) => void;
  onCancel?: () => boolean;
}): Promise<Blob> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new AudioMemoryBoundError(
      `${label}: compressed audio source ${Math.round(declared / 1024 / 1024)}MiB exceeds the fetch bound`,
    );
  }

  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > maxBytes) {
      throw new AudioMemoryBoundError(`${label}: compressed audio source exceeds the fetch bound`);
    }

    onReceived?.(blob.size);
    return blob;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    if (onCancel?.()) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`${label}: audio fetch canceled`);
    }

    const { done, value } = await reader.read();
    if (done) break;
    // Charge BEFORE retaining the chunk: an over-budget arrival never
    // becomes an untracked allocation.
    onReceived?.(seen + value.byteLength);
    seen += value.byteLength;
    if (seen > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AudioMemoryBoundError(`${label}: compressed audio source exceeds the fetch bound`);
    }

    chunks.push(value);
  }

  return new Blob(chunks as BlobPart[]);
}

/** Compressed-source fetch bound: the compressed input can never need more
 *  room than the per-clip DECODED bound it decodes into. */
const MAX_AUDIO_FETCH_BYTES = VED_MAX_DECODED_AUDIO_BYTES;

export interface AudibleElementCandidate {
  element: AudioElement | VideoElement;
  mediaAsset: MediaAsset | null;
}

export function collectAudibleCandidates({
  tracks,
  mediaAssets,
}: {
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
}): AudibleElementCandidate[] {
  const allTracks = [...tracks.overlay, tracks.main, ...tracks.audio];
  const mediaMap = new Map(mediaAssets.map((a) => [a.id, a]));
  const candidates: AudibleElementCandidate[] = [];

  for (const track of allTracks) {
    if (canTrackHaveAudio(track) && track.muted) continue;

    for (const element of track.elements) {
      if (!canElementHaveAudio(element)) continue;
      if (element.duration <= 0) continue;

      const mediaAsset = hasMediaId(element) ? (mediaMap.get(element.mediaId) ?? null) : null;
      if (!doesElementHaveEnabledAudio({ element, mediaAsset })) continue;

      candidates.push({ element, mediaAsset });
    }
  }

  return candidates;
}

export function timelineHasAudio({ tracks, mediaAssets }: { tracks: SceneTracks; mediaAssets: MediaAsset[] }): boolean {
  return collectAudibleCandidates({ tracks, mediaAssets }).some(({ element }) => !isElementMuted({ element }));
}

export async function collectAudioElements({
  tracks,
  mediaAssets,
  audioContext,
  budget,
  onCancel,
}: {
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
  audioContext: AudioContext;
  /** Shared lifetime budget (HIS arch E): the caller's mix output, retime
   *  working copies and mastering buffer charge the SAME budget. */
  budget?: AudioWorkingSet;
  onCancel?: () => boolean;
}): Promise<CollectedAudioElement[]> {
  const candidates = collectAudibleCandidates({ tracks, mediaAssets });
  const mediaMap = new Map<string, MediaAsset>(mediaAssets.map((media) => [media.id, media]));
  const workset = budget ?? new AudioWorkingSet();

  // Phase 1 (HIS v13 area 6): reserve EVERY candidate's estimated peak
  // working set BEFORE any fetch/allocation/decode. A breach fails the
  // render before a single byte is decoded.
  const eligible = candidates.filter(
    ({ element, mediaAsset }) =>
      element.type === "audio" ||
      (element.type === "video" && !!mediaAsset && mediaSupportsAudio({ media: mediaAsset })),
  );
  const reservations = eligible.map(({ element, mediaAsset }) => {
    const pcm = estimateCandidatePcm({ element, mediaAsset, sampleRate: audioContext.sampleRate });
    const peak = pcm * (element.type === "video" ? VIDEO_DECODE_PEAK_MULTIPLIER : AUDIO_DECODE_PEAK_MULTIPLIER);
    workset.reserve({ bytes: peak, label: mediaAsset?.name ?? element.name ?? element.id });
    return peak;
  });

  // Phase 2: decode with BOUNDED CONCURRENCY; each completion settles its
  // reservation into the real decoded charge, failures release it.
  const tasks = eligible.map(({ element, mediaAsset }, index) => {
    const label = mediaAsset?.name ?? element.name ?? element.id;
    // The reservation MUTATES: the phase-1 estimate is replaced by the
    // measured probe peak inside the decode (HIS v15), and settle/release
    // always act on the CURRENT reservation.
    let currentReservation = reservations[index];
    const onMeasured = (measured: number): void => {
      workset.replaceReservation({ oldBytes: currentReservation, newBytes: measured, label });
      currentReservation = measured;
    };
    // Compressed fetch bytes are charged as they arrive (HIS v16
    // group 6): a 768MiB library fetch no longer allocates untracked
    // while holding only a tiny estimate reservation. The probe's
    // measured replacement absorbs these bytes (its file.size term).
    const onFetchChunk = (delta: number): void => {
      workset.reserve({ bytes: delta, label });
      currentReservation += delta;
    };
    return async (): Promise<CollectedAudioElement | null> => {
      try {
        const audioBuffer =
          element.type === "audio"
            ? await resolveAudioBufferForElement({
                element,
                mediaMap,
                audioContext,
                onMeasured,
                onFetchChunk,
                onCancel,
              })
            : mediaAsset
              ? await resolveAudioBufferForAsset({ asset: mediaAsset, audioContext, onMeasured, onCancel })
              : null;
        if (!audioBuffer) {
          workset.release({ bytes: currentReservation });
          return null;
        }

        workset.settle({
          reservedBytes: currentReservation,
          actualBytes: audioBuffer.length * audioBuffer.numberOfChannels * 4,
          label,
        });
        return {
          timelineElement: element,
          buffer: audioBuffer,
          startTime: element.startTime / TICKS_PER_SECOND,
          duration: element.duration / TICKS_PER_SECOND,
          trimStart: element.trimStart / TICKS_PER_SECOND,
          trimEnd: element.trimEnd / TICKS_PER_SECOND,
          volume: resolveEffectiveAudioGain({
            element,
            trackMuted: false,
            localTime: 0,
          }),
          muted: isElementMuted({ element }),
          retime: element.retime,
        };
      } catch (error) {
        workset.release({ bytes: currentReservation });
        throw error;
      }
    };
  });

  const resolvedElements = await runBounded(tasks, { shouldStop: onCancel });
  return resolvedElements.filter((element): element is CollectedAudioElement => element !== null);
}

async function resolveAudioBufferForElement({
  element,
  mediaMap,
  audioContext,
  onMeasured,
  onFetchChunk,
  onCancel,
}: {
  element: AudioElement;
  mediaMap: Map<string, MediaAsset>;
  audioContext: AudioContext;
  onMeasured?: (measuredPeakBytes: number) => void;
  onFetchChunk?: (receivedDeltaBytes: number) => void;
  onCancel?: () => boolean;
}): Promise<AudioBuffer | null> {
  try {
    if (element.sourceType === "upload") {
      const asset = mediaMap.get(element.mediaId);
      if (!asset) return null;
      return await resolveAudioBufferForAsset({ asset, audioContext, onMeasured, onCancel });
    }

    if (element.buffer) return element.buffer;

    const response = await fetch(element.sourceUrl);
    if (!response.ok) {
      throw new Error(`Library audio fetch failed: ${response.status}`);
    }

    // SAME native-metadata pre-validation + bounded streaming decode as
    // uploaded media (HIS arch E): no whole-source decodeAudioData, and
    // the compressed read itself is bounded (HIS v15).
    let fetched = 0;
    const blob = await boundedResponseBlob({
      response,
      maxBytes: MAX_AUDIO_FETCH_BYTES,
      label: element.name ?? element.id,
      onReceived: (total) => {
        const delta = total - fetched;
        fetched = total;
        if (delta > 0) onFetchChunk?.(delta);
      },
      onCancel,
    });
    return await decodeFileAudioBuffer({
      file: blob,
      audioContext,
      label: element.name ?? element.id,
      requireDecodable: true,
      onMeasured,
      onCancel,
    });
  } catch (error) {
    if (error instanceof AudioMemoryBoundError) throw error;
    throw new Error(
      `Failed to decode library audio ${element.name ?? element.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function resolveAudioBufferForAsset({
  asset,
  audioContext,
  onMeasured,
  onCancel,
}: {
  asset: MediaAsset;
  audioContext: AudioContext;
  onMeasured?: (measuredPeakBytes: number) => void;
  onCancel?: () => boolean;
}): Promise<AudioBuffer | null> {
  return decodeFileAudioBuffer({
    file: asset.file,
    audioContext,
    label: asset.name,
    requireDecodable: asset.type === "audio",
    onMeasured,
    onCancel,
  });
}

/** Probe + bounded streaming decode for ANY file source (HIS arch E): the
 *  SAME metadata pre-validation and during-stream bound checks apply to
 *  uploaded media and fetched library audio alike. Exported for the
 *  playback manager so the editor's playback decode path shares this ONE
 *  bounded implementation instead of maintaining an unfenced copy. */
export async function decodeFileAudioBuffer({
  file,
  audioContext,
  label,
  requireDecodable = false,
  onMeasured,
  onCancel,
}: {
  file: Blob;
  audioContext: AudioContext;
  label: string;
  requireDecodable?: boolean;
  /** Called once the container probe returns REAL channels/rate/duration,
   *  with the measured peak working set (compressed source + native PCM +
   *  channel copies + resampled output) BEFORE any PCM allocation. The
   *  caller swaps its estimate reservation for this value. */
  onMeasured?: (measuredPeakBytes: number) => void;
  /** Cancellation is checked INSIDE the stream/decode, not only between
   *  tasks (HIS v15). Throwing aborts the decode. */
  onCancel?: () => boolean;
}): Promise<AudioBuffer | null> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!audioTrack) return null;

    // Native metadata pre-validation (HIS arch E): channels, sample rate
    // and duration are obtained from the container BEFORE any
    // whole-source decode, and the decoded-size bound is validated
    // against THOSE values. A source whose metadata cannot be validated
    // is REFUSED with an explicit bound error - never decoded blind,
    // never silently dropped or trimmed.
    const probeChannels = await audioTrack.getNumberOfChannels();
    const probeRate = await audioTrack.getSampleRate();
    const probeDuration = await audioTrack.computeDuration();
    if (
      !Number.isSafeInteger(probeChannels) ||
      probeChannels <= 0 ||
      !Number.isFinite(probeRate) ||
      probeRate <= 0 ||
      !Number.isFinite(probeDuration) ||
      probeDuration < 0
    ) {
      throw new AudioMemoryBoundError(
        `${label}: native audio metadata unavailable; the decode bound cannot be verified, refusing decode`,
      );
    }

    assertDecodedBudget({
      samples: Math.ceil(probeDuration * probeRate),
      channels: probeChannels,
      sampleRate: probeRate,
      label,
    });
    // Measured peak as an EXPLICIT per-phase sum (HIS v16 group 6 - the
    // clamped multiplier formula undercounted twice): the retained sink
    // chunks keep ALL native channels, while the channel copies, native
    // AudioBuffer and resampled output are the downmixed output channel
    // count; the resampled output is sized at the TARGET rate, so a
    // low-native -> high-target resample's growth is charged. Decoder-
    // internal allocations (mediabunny/OfflineAudioContext) cannot be
    // limited from this consumer; the bounded reserved allowance for
    // them is folded into this sum (see DECODER_INTERNAL_MARGIN_CAP).
    const targetRate = audioContext.sampleRate;
    const outChannels = Math.min(MAX_AUDIO_CHANNELS, probeChannels);
    const nativeChunkPCM = Math.ceil(probeDuration * probeRate) * probeChannels * 4; // retained chunks: ALL channels
    const outPCM = Math.ceil(probeDuration * probeRate) * outChannels * 4; // channel copies + native buffer (x2 below)
    const resampledPCM = Math.ceil(probeDuration * Math.max(probeRate, targetRate)) * outChannels * 4;
    // The measured peak carries the bounded decoder-internal margin.
    let measuredPeak = file.size + nativeChunkPCM + 2 * outPCM + resampledPCM + decoderMarginFor(nativeChunkPCM);
    onMeasured?.(measuredPeak);
    // Probe-vs-actual growth (HIS v18 audio acceptance): the reservation
    // above is derived from PROBE metadata. A source whose real stream
    // outgrows its probed duration/channels must RE-MEASURE the
    // reservation DURING streaming - otherwise the aggregate peak can
    // exceed the measured reservation before settle. The in-stream
    // per-clip assert below stays the hard wall; this keeps the shared
    // reservation truthful on the way there.
    let measuredNativePCM = nativeChunkPCM;
    if (requireDecodable && !(await audioTrack.canDecode())) {
      throw new Error(`${label}: audio codec is not decodable in this environment`);
    }

    const sink = new AudioBufferSink(audioTrack);
    const targetSampleRate = audioContext.sampleRate;

    const chunks: AudioBuffer[] = [];
    let totalSamples = 0;

    for await (const { buffer } of sink.buffers(0)) {
      if (onCancel?.()) throw new Error(`${label}: audio decode canceled`);
      // Bound DURING streaming decode, BEFORE the chunk is retained
      // (HIS v16 group 6: the check ran after storing, and clamped the
      // retained chunk's real channel count to stereo). The would-be
      // accumulation is checked with the chunk's ACTUAL channels.
      const wouldSamples = totalSamples + buffer.length;
      assertDecodedBudget({
        samples: wouldSamples,
        channels: buffer.numberOfChannels,
        sampleRate: buffer.sampleRate,
        label,
      });
      // Re-measure on growth past the probe-based reservation BEFORE
      // retaining the chunk: the shared budget must admit the corrected
      // peak before the memory that needs it exists (HIS v19).
      const actualNative = wouldSamples * buffer.numberOfChannels * 4;
      if (actualNative > measuredNativePCM) {
        measuredNativePCM = actualNative;
        const actualOutChannels = Math.min(MAX_AUDIO_CHANNELS, buffer.numberOfChannels);
        const actualOut = wouldSamples * actualOutChannels * 4;
        const actualResampled =
          Math.ceil(wouldSamples * (Math.max(buffer.sampleRate, targetSampleRate) / buffer.sampleRate)) *
          actualOutChannels *
          4;
        measuredPeak = file.size + actualNative + 2 * actualOut + actualResampled + decoderMarginFor(actualNative);
        onMeasured?.(measuredPeak);
      }

      chunks.push(buffer);
      totalSamples = wouldSamples;
    }

    if (chunks.length === 0) return null;

    // Final re-measure BEFORE the post-loop allocations: the admitted
    // reservation must cover the channel copies, the native AudioBuffer
    // and the OfflineAudioContext output that are allocated next. With
    // unchanged numbers this is a no-op replace, but it re-checks the
    // aggregate against any concurrent clips' growth since the last
    // in-stream measurement, so no controlled allocation happens while
    // the shared budget would refuse it.
    onMeasured?.(measuredPeak);

    const nativeSampleRate = chunks[0].sampleRate;
    const numChannels = Math.min(MAX_AUDIO_CHANNELS, chunks[0].numberOfChannels);

    const nativeChannels = Array.from({ length: numChannels }, () => new Float32Array(totalSamples));
    let offset = 0;
    for (const chunk of chunks) {
      for (let channel = 0; channel < numChannels; channel++) {
        const sourceData = chunk.getChannelData(Math.min(channel, chunk.numberOfChannels - 1));
        nativeChannels[channel].set(sourceData, offset);
      }

      offset += chunk.length;
    }

    if (onCancel?.()) throw new Error(`${label}: audio decode canceled`);
    // use OfflineAudioContext for high-quality resampling to target rate
    const outputSamples = Math.ceil(totalSamples * (targetSampleRate / nativeSampleRate));
    // Bound the RESAMPLED OUTPUT before creating it: an extreme upsample
    // can exceed the per-clip bound even when the native PCM stayed
    // under it.
    assertDecodedBudget({ samples: outputSamples, channels: numChannels, sampleRate: targetSampleRate, label });
    const offlineContext = new OfflineAudioContext(numChannels, outputSamples, targetSampleRate);

    const nativeBuffer = audioContext.createBuffer(numChannels, totalSamples, nativeSampleRate);
    for (let ch = 0; ch < numChannels; ch++) {
      nativeBuffer.copyToChannel(nativeChannels[ch], ch);
    }

    const sourceNode = offlineContext.createBufferSource();
    sourceNode.buffer = nativeBuffer;
    sourceNode.connect(offlineContext.destination);
    sourceNode.start(0);

    return await offlineContext.startRendering();
  } catch (error) {
    // Fail closed (HIS arch E): a decode failure is an explicit render
    // failure. Returning null here would render WITHOUT this audio -
    // silently lost audio is exactly what the bound design forbids.
    if (error instanceof AudioMemoryBoundError) throw error;
    throw new Error(`Failed to decode audio for ${label}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    input.dispose();
  }
}

interface AudioMixSource {
  timelineElement: AudioCapableElement;
  file: File;
  startTime: number;
  duration: number;
  trimStart: number;
  trimEnd: number;
  volume: number;
  retime?: RetimeConfig;
  /** See AudioClipSource.chargedFetchBytes. */
  chargedFetchBytes?: number;
}

export interface AudioClipSource {
  timelineElement: AudioCapableElement;
  id: string;
  sourceKey: string;
  file: File;
  startTime: number;
  duration: number;
  trimStart: number;
  trimEnd: number;
  volume: number;
  muted: boolean;
  retime?: RetimeConfig;
  /** Compressed bytes SETTLED into the budget's charged total for this
   *  retained File. Whoever drops the clip must uncharge exactly this
   *  amount so a long-lived budget never leaks fetch bytes. */
  chargedFetchBytes?: number;
}

async function fetchLibraryAudioSource({
  element,
  volume,
  budget,
}: {
  element: LibraryAudioElement;
  volume: number;
  /** Shared lifetime budget (HIS v18 audio acceptance): library fetch
   *  bytes charge the SAME budget as decoded clips - no independent
   *  unfenced fetch path. */
  budget?: AudioWorkingSet;
}): Promise<AudioMixSource | null> {
  // Compressed bytes charge the budget as they arrive; a failed fetch
  // releases what it reserved so one bad source cannot starve the rest.
  // Ownership discipline: reserve FIRST, then advance the ownership
  // counter by the ADMITTED delta only. A refused delta (reserve threw)
  // is never added here, so the failure path below can never release
  // bytes that belong to OTHER clips' reservations.
  let fetchedReserved = 0;
  const onReceived = (total: number): void => {
    const delta = total - fetchedReserved;
    if (delta <= 0) return;
    budget?.reserve({ bytes: delta, label: element.name ?? element.id });
    fetchedReserved += delta;
  };
  try {
    const response = await fetch(element.sourceUrl);
    if (!response.ok) {
      throw new Error(`Library audio fetch failed: ${response.status}`);
    }

    const blob = await boundedResponseBlob({
      response,
      maxBytes: MAX_AUDIO_FETCH_BYTES,
      label: element.name ?? element.id,
      onReceived,
    });
    const file = new File([blob], `${element.name}.mp3`, {
      type: "audio/mpeg",
    });
    // Settle the fetch reservations into a CHARGE on the retained File
    // (tagged on the returned clip) so a long-lived budget stays truthful
    // after handoff; the tag tells the owner what to uncharge on drop.
    // Done AFTER File construction so a constructor failure still finds
    // the reservation held and released by the catch below.
    let chargedFetchBytes = 0;
    if (budget && blob.size > 0) {
      if (fetchedReserved > 0) {
        budget.settle({ reservedBytes: fetchedReserved, actualBytes: blob.size, label: element.name ?? element.id });
        fetchedReserved = 0;
      } else {
        budget.charge({ bytes: blob.size, label: element.name ?? element.id });
      }

      chargedFetchBytes = blob.size;
    }

    return {
      timelineElement: element,
      file,
      chargedFetchBytes,
      startTime: element.startTime / TICKS_PER_SECOND,
      duration: element.duration / TICKS_PER_SECOND,
      trimStart: element.trimStart / TICKS_PER_SECOND,
      trimEnd: element.trimEnd / TICKS_PER_SECOND,
      volume,
      retime: element.retime,
    };
  } catch (error) {
    // Release ONLY the bytes this fetch actually admitted.
    if (fetchedReserved > 0) budget?.release({ bytes: fetchedReserved });
    // A memory-bound refusal is an EXPLICIT failure: dropping the clip
    // to null would render/play WITHOUT its audio - silently lost audio
    // is exactly what the bound design forbids. Ordinary fetch errors
    // (network, missing file) keep the existing tolerate-and-skip path.
    if (error instanceof AudioMemoryBoundError) throw error;
    console.warn("Failed to fetch library audio:", error);
    return null;
  }
}

async function fetchLibraryAudioClip({
  element,
  muted,
  volume,
  budget,
}: {
  element: LibraryAudioElement;
  muted: boolean;
  volume: number;
  /** Shared lifetime budget (HIS v18 audio acceptance): see
   *  fetchLibraryAudioSource. */
  budget?: AudioWorkingSet;
}): Promise<AudioClipSource | null> {
  // Ownership discipline: reserve FIRST, then advance the ownership
  // counter by the ADMITTED delta only (see fetchLibraryAudioSource).
  let fetchedReserved = 0;
  const onReceived = (total: number): void => {
    const delta = total - fetchedReserved;
    if (delta <= 0) return;
    budget?.reserve({ bytes: delta, label: element.name ?? element.id });
    fetchedReserved += delta;
  };
  try {
    const response = await fetch(element.sourceUrl);
    if (!response.ok) {
      throw new Error(`Library audio fetch failed: ${response.status}`);
    }

    const blob = await boundedResponseBlob({
      response,
      maxBytes: MAX_AUDIO_FETCH_BYTES,
      label: element.name ?? element.id,
      onReceived,
    });
    const file = new File([blob], `${element.name}.mp3`, {
      type: "audio/mpeg",
    });
    // Settle reservations into a tagged charge, after File construction
    // (see fetchLibraryAudioSource).
    let chargedFetchBytes = 0;
    if (budget && blob.size > 0) {
      if (fetchedReserved > 0) {
        budget.settle({ reservedBytes: fetchedReserved, actualBytes: blob.size, label: element.name ?? element.id });
        fetchedReserved = 0;
      } else {
        budget.charge({ bytes: blob.size, label: element.name ?? element.id });
      }

      chargedFetchBytes = blob.size;
    }

    return {
      timelineElement: element,
      id: element.id,
      sourceKey: element.id,
      file,
      chargedFetchBytes,
      startTime: element.startTime,
      duration: element.duration,
      trimStart: element.trimStart,
      trimEnd: element.trimEnd,
      volume,
      muted,
      retime: element.retime,
    };
  } catch (error) {
    // Release ONLY the bytes this fetch actually admitted.
    if (fetchedReserved > 0) budget?.release({ bytes: fetchedReserved });
    // Memory-bound refusals propagate as explicit failures (see
    // fetchLibraryAudioSource); they never become silently missing audio.
    if (error instanceof AudioMemoryBoundError) throw error;
    console.warn("Failed to fetch library audio:", error);
    return null;
  }
}

function collectMediaAudioSource({
  element,
  mediaAsset,
  volume,
}: {
  element: AudioCapableElement;
  mediaAsset: MediaAsset;
  volume: number;
}): AudioMixSource {
  return {
    timelineElement: element,
    file: mediaAsset.file,
    startTime: element.startTime / TICKS_PER_SECOND,
    duration: element.duration / TICKS_PER_SECOND,
    trimStart: element.trimStart / TICKS_PER_SECOND,
    trimEnd: element.trimEnd / TICKS_PER_SECOND,
    volume,
    retime: element.retime,
  };
}

function collectMediaAudioClip({
  element,
  mediaAsset,
  muted,
  volume,
}: {
  element: AudioCapableElement;
  mediaAsset: MediaAsset;
  muted: boolean;
  volume: number;
}): AudioClipSource {
  return {
    timelineElement: element,
    id: element.id,
    sourceKey: mediaAsset.id,
    file: mediaAsset.file,
    startTime: element.startTime / TICKS_PER_SECOND,
    duration: element.duration / TICKS_PER_SECOND,
    trimStart: element.trimStart / TICKS_PER_SECOND,
    trimEnd: element.trimEnd / TICKS_PER_SECOND,
    volume,
    muted,
    retime: element.retime,
  };
}

export async function collectAudioMixSources({
  tracks,
  mediaAssets,
  budget,
}: {
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
  /** Shared lifetime budget for library fetch bytes (HIS v18 audio
   *  acceptance); omitted only by callers with no decode lifecycle.
   *  Memory-bound refusals are RE-THROWN (explicit failure, never a
   *  silently dropped clip); ordinary fetch errors stay tolerated. */
  budget?: AudioWorkingSet;
}): Promise<AudioMixSource[]> {
  const orderedTracks = [...tracks.overlay, tracks.main, ...tracks.audio];
  const audioMixSources: AudioMixSource[] = [];
  const mediaMap = new Map<string, MediaAsset>(mediaAssets.map((asset) => [asset.id, asset]));
  const pendingLibrarySources: Array<Promise<AudioMixSource | null>> = [];

  for (const track of orderedTracks) {
    if (canTrackHaveAudio(track) && track.muted) continue;

    for (const element of track.elements) {
      if (!canElementHaveAudio(element)) continue;
      if (isElementMuted({ element })) continue;
      const mediaAsset = hasMediaId(element) ? (mediaMap.get(element.mediaId) ?? null) : null;
      if (!doesElementHaveEnabledAudio({ element, mediaAsset })) continue;
      const volume = resolveEffectiveAudioGain({
        element,
        localTime: 0,
      });

      if (element.type === "audio") {
        if (element.sourceType === "upload") {
          const mediaAsset = mediaMap.get(element.mediaId);
          if (!mediaAsset) continue;

          audioMixSources.push(collectMediaAudioSource({ element, mediaAsset, volume }));
        } else {
          pendingLibrarySources.push(fetchLibraryAudioSource({ element, volume, budget }));
        }

        continue;
      }

      if (element.type === "video") {
        if (mediaAsset && mediaSupportsAudio({ media: mediaAsset })) {
          audioMixSources.push(collectMediaAudioSource({ element, mediaAsset, volume }));
        }
      }
    }
  }

  const resolvedLibrarySources = await Promise.allSettled(pendingLibrarySources);
  // Whole-batch ownership (HIS v2 review): every fetch that SETTLED a
  // charge but is not returned to the caller must have that charge
  // released HERE - Promise.all would reject early, strand the
  // successful siblings' charges on a long-lived budget, and let
  // still-running fetches settle after the caller gave up.
  const failed = resolvedLibrarySources.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) {
    for (const result of resolvedLibrarySources) {
      if (result.status === "fulfilled" && result.value?.chargedFetchBytes) {
        budget?.uncharge({ bytes: result.value.chargedFetchBytes });
      }
    }

    throw failed.reason;
  }

  for (const result of resolvedLibrarySources) {
    if (result.status === "fulfilled" && result.value) audioMixSources.push(result.value);
  }

  return audioMixSources;
}

export async function collectAudioClips({
  tracks,
  mediaAssets,
  budget,
}: {
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
  /** Shared lifetime budget for library fetch bytes (HIS v18 audio
   *  acceptance); omitted only by callers with no decode lifecycle.
   *  Memory-bound refusals are RE-THROWN (explicit failure, never a
   *  silently dropped clip); ordinary fetch errors stay tolerated. */
  budget?: AudioWorkingSet;
}): Promise<AudioClipSource[]> {
  const orderedTracks = [...tracks.overlay, tracks.main, ...tracks.audio];
  const clips: AudioClipSource[] = [];
  const mediaMap = new Map<string, MediaAsset>(mediaAssets.map((asset) => [asset.id, asset]));
  const pendingLibraryClips: Array<Promise<AudioClipSource | null>> = [];

  for (const track of orderedTracks) {
    const isTrackMuted = canTrackHaveAudio(track) && track.muted;

    for (const element of track.elements) {
      if (!canElementHaveAudio(element)) continue;

      const mediaAsset = hasMediaId(element) ? (mediaMap.get(element.mediaId) ?? null) : null;
      if (!doesElementHaveEnabledAudio({ element, mediaAsset })) continue;

      const muted = isTrackMuted || isElementMuted({ element });
      const volume = resolveEffectiveAudioGain({
        element,
        trackMuted: isTrackMuted,
        localTime: 0,
      });

      if (element.type === "audio") {
        if (element.sourceType === "upload") {
          const mediaAsset = mediaMap.get(element.mediaId);
          if (!mediaAsset) continue;

          clips.push(
            collectMediaAudioClip({
              element,
              mediaAsset,
              muted,
              volume,
            }),
          );
        } else {
          pendingLibraryClips.push(fetchLibraryAudioClip({ element, muted, volume, budget }));
        }

        continue;
      }

      if (element.type === "video") {
        if (mediaAsset && mediaSupportsAudio({ media: mediaAsset })) {
          clips.push(
            collectMediaAudioClip({
              element,
              mediaAsset,
              muted,
              volume,
            }),
          );
        }
      }
    }
  }

  const resolvedLibraryClips = await Promise.allSettled(pendingLibraryClips);
  // Whole-batch ownership: see collectAudioMixSources.
  const failed = resolvedLibraryClips.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) {
    for (const result of resolvedLibraryClips) {
      if (result.status === "fulfilled" && result.value?.chargedFetchBytes) {
        budget?.uncharge({ bytes: result.value.chargedFetchBytes });
      }
    }

    throw failed.reason;
  }

  for (const result of resolvedLibraryClips) {
    if (result.status === "fulfilled" && result.value) clips.push(result.value);
  }

  return clips;
}

export async function createTimelineAudioBuffer({
  tracks,
  mediaAssets,
  duration,
  sampleRate = EXPORT_SAMPLE_RATE,
  audioContext,
  onCancel,
}: {
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
  duration: number;
  sampleRate?: number;
  audioContext?: AudioContext;
  onCancel?: () => boolean;
}): Promise<AudioBuffer | null> {
  const context = audioContext ?? createAudioContext({ sampleRate });

  // ONE lifetime budget (HIS arch E): decoded clips, the mix output, the
  // retime working copies and the mastering copy are ALL charged against
  // the same aggregate bound - never separate per-stage caps that could
  // sum past it.
  const budget = new AudioWorkingSet();

  const audioElements = await collectAudioElements({
    tracks,
    mediaAssets,
    audioContext: context,
    budget,
    onCancel,
  });

  if (audioElements.length === 0) return null;

  const outputChannels = 2;
  const durationSeconds = duration / TICKS_PER_SECOND;
  const outputLength = Math.ceil(durationSeconds * sampleRate);
  // Charge the final mix output BEFORE allocating it.
  budget.charge({ bytes: outputChannels * outputLength * 4, label: "timeline mix output" });
  const outputBuffer = context.createBuffer(outputChannels, outputLength, sampleRate);

  for (const element of audioElements) {
    if (onCancel?.()) throw new Error("audio render canceled");
    if (element.muted) continue;

    const renderedBuffer = shouldMaintainPitch({
      rate: element.retime?.rate ?? 1,
      maintainPitch: element.retime?.maintainPitch,
    })
      ? await renderRetimedBuffer({
          audioContext: context,
          sourceBuffer: element.buffer,
          trimStart: element.trimStart,
          clipDuration: element.duration,
          retime: element.retime,
          maintainPitch: true,
          budget,
          onCancel,
        })
      : undefined;
    // The retimed working set was transient (released inside the render
    // call); the RETAINED retimed buffer charges the lifetime budget until
    // it is mixed and its reference dropped.
    const renderedBytes = renderedBuffer ? renderedBuffer.length * renderedBuffer.numberOfChannels * 4 : 0;
    if (renderedBuffer) budget.charge({ bytes: renderedBytes, label: "retimed clip output" });

    mixAudioChannels({
      element,
      buffer: renderedBuffer ?? element.buffer,
      trimStart: renderedBuffer ? 0 : element.trimStart,
      retime: renderedBuffer ? undefined : element.retime,
      outputBuffer,
      outputLength,
      sampleRate,
    });
    if (renderedBuffer) budget.uncharge({ bytes: renderedBytes }); // mixed; reference dropped
  }

  // Charge the mastering copy BEFORE the pass allocates it (HIS v15: the
  // charge used to happen after the buffer already existed). The copy is
  // the same shape as the mix output, so the estimate is exact.
  const masteringBytes = outputBuffer.length * outputBuffer.numberOfChannels * 4;
  budget.charge({ bytes: masteringBytes, label: "mastering output" });
  const mastered = await applyAudioMasteringToBuffer({ audioBuffer: outputBuffer });
  if (mastered === outputBuffer) {
    // In-place pass: no second buffer exists; drop the pre-charge.
    budget.uncharge({ bytes: masteringBytes });
  }

  return mastered;
}

function collectPeakRange({
  buffer,
  count,
  startSample,
  endSample,
}: {
  buffer: AudioBuffer;
  count: number;
  startSample: number;
  endSample: number;
}): Float32Array {
  const channels = buffer.numberOfChannels;
  const peaks = new Float32Array(count);

  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < count; i++) {
      const { bucketStart: start, bucketEnd: end } = getSampleBucketRange({
        startSample,
        endSample,
        bucketIndex: i,
        bucketCount: count,
      });
      for (let j = start; j < end; j++) {
        const abs = Math.abs(data[j]);
        if (abs > peaks[i]) peaks[i] = abs;
      }
    }
  }

  return peaks;
}

export function extractPeakRange({
  buffer,
  count,
  startSample,
  endSample,
}: {
  buffer: AudioBuffer;
  count: number;
  startSample: number;
  endSample: number;
}): number[] {
  return Array.from(
    collectPeakRange({
      buffer,
      count,
      startSample,
      endSample,
    }),
  );
}

export function getSampleBucketRange({
  startSample,
  endSample,
  bucketIndex,
  bucketCount,
}: {
  startSample: number;
  endSample: number;
  bucketIndex: number;
  bucketCount: number;
}): {
  bucketStart: number;
  bucketEnd: number;
} {
  const rangeLength = Math.max(0, endSample - startSample);
  const bucketStart = startSample + Math.floor((bucketIndex * rangeLength) / bucketCount);
  const bucketEnd = startSample + Math.floor(((bucketIndex + 1) * rangeLength) / bucketCount);
  return {
    bucketStart,
    bucketEnd: Math.max(bucketStart, bucketEnd),
  };
}

export function extractRmsBuckets({ buffer, buckets }: { buffer: AudioBuffer; buckets: SampleBucket[] }): number[] {
  return computeRmsBuckets({ buffer, buckets });
}

/**
 * Computes per-bucket waveform amplitude using the maximum RMS over a short
 * analysis window inside each bucket.
 *
 * A naive mean-RMS over a whole bucket averages silence together with nearby
 * sound, which smears transitions (e.g. the onset of speech) across the
 * bucket and makes the waveform respond late. Taking the max over fixed
 * short windows (~20 ms) preserves the smooth, non-jittery RMS character
 * while making transitions land where they actually happen in the audio.
 *
 * Channels are combined per-window before taking the max, so the measure
 * reflects total energy regardless of stereo layout.
 */
export function extractRmsRange({
  buffer,
  count,
  startSample,
  endSample,
}: {
  buffer: AudioBuffer;
  count: number;
  startSample: number;
  endSample: number;
}): number[] {
  return extractRmsBuckets({
    buffer,
    buckets: Array.from({ length: count }, (_, bucketIndex) =>
      getSampleBucketRange({
        startSample,
        endSample,
        bucketIndex,
        bucketCount: count,
      }),
    ),
  });
}

function mixAudioChannels({
  element,
  buffer,
  trimStart,
  retime,
  outputBuffer,
  outputLength,
  sampleRate,
}: {
  element: CollectedAudioElement;
  buffer: AudioBuffer;
  trimStart: number;
  retime?: RetimeConfig;
  outputBuffer: AudioBuffer;
  outputLength: number;
  sampleRate: number;
}): void {
  const { startTime, duration: elementDuration } = element;

  const outputStartSample = Math.floor(startTime * sampleRate);
  const renderedLength = Math.ceil(elementDuration * sampleRate);

  const outputChannels = 2;
  for (let channel = 0; channel < outputChannels; channel++) {
    const outputData = outputBuffer.getChannelData(channel);
    const sourceChannel = Math.min(channel, buffer.numberOfChannels - 1);
    const sourceData = buffer.getChannelData(sourceChannel);

    for (let i = 0; i < renderedLength; i++) {
      const outputIndex = outputStartSample + i;
      if (outputIndex >= outputLength) break;

      const clipTime = i / sampleRate;
      const sourceTime = trimStart + getSourceTimeAtClipTime({ clipTime, retime });
      const sourceIndex = sourceTime * buffer.sampleRate;
      if (sourceIndex >= sourceData.length) break;

      const lowerIndex = Math.floor(sourceIndex);
      const upperIndex = Math.min(sourceData.length - 1, lowerIndex + 1);
      const fraction = sourceIndex - lowerIndex;
      const gain = hasAnimatedVolume({ element: element.timelineElement })
        ? resolveEffectiveAudioGain({
            element: element.timelineElement,
            localTime: clipTime,
          })
        : element.volume;
      outputData[outputIndex] += (sourceData[lowerIndex] * (1 - fraction) + sourceData[upperIndex] * fraction) * gain;
    }
  }
}
