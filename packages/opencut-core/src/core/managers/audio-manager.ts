import type { EditorCore } from "../index.js";
import { TICKS_PER_SECOND } from "../../wasm/index.js";
import { clampRetimeRate, shouldMaintainPitch } from "../../retime/rate.js";
import type { AudioClipSource } from "../../media/audio.js";
import { createAudioContext, collectAudioClips, decodeFileAudioBuffer, AudioWorkingSet } from "../../media/audio.js";
import { buildAudioGainAutomation, hasAnimatedVolume } from "../../timeline/audio-state.js";
import { createAudioMasteringChain } from "../../media/audio-mastering.js";
import { getClipTimeAtSourceTime, getSourceTimeAtClipTime, renderRetimedBuffer } from "../../retime/index.js";
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input, type WrappedAudioBuffer } from "mediabunny";
import { toast } from "sonner";

export class AudioManager {
  private audioContext: AudioContext | null = null;

  private preparationAbort = new AbortController();

  private masterGain: GainNode | null = null;

  private playbackStartTime = 0;

  private playbackStartContextTime = 0;

  private scheduleTimer: number | null = null;

  private lookaheadSeconds = 2;

  private scheduleIntervalMs = 500;

  private clips: AudioClipSource[] = [];

  /** LIFETIME-owned budget (HIS v19 review): created once and never
   *  rotated. A per-session replacement orphaned IN-FLIGHT reservations
   *  (a running decode holds the old object while the new one admits
   *  concurrent work), so one budget owns every admission for as long as
   *  this manager's caches live. Ledgers below record retained bytes so
   *  cache clears can uncharge exactly what they drop. */
  private audioBudget: AudioWorkingSet | null = null;

  /** Retained bytes charged to the budget for cached decoded/prepared
   *  buffers; uncharged when the corresponding cache is cleared. */
  private decodedBufferCharges = new Map<string, number>();

  private preparedBufferCharges = new Map<string, number>();

  private sinks = new Map<string, AudioBufferSink>();

  private inputs = new Map<string, Input>();

  private activeClipIds = new Set<string>();

  private clipIterators = new Map<string, AsyncGenerator<WrappedAudioBuffer, void, unknown>>();

  private queuedSources = new Set<AudioBufferSourceNode>();

  private preparedClipBuffers = new Map<string, Promise<AudioBuffer | null>>();

  private decodedBuffers = new Map<string, Promise<AudioBuffer | null>>();

  private playbackSessionId = 0;

  private lastIsPlaying = false;

  private lastVolume = 1;

  private playbackLatencyCompensationSeconds = 0;

  private unsubscribers: Array<() => void> = [];

  constructor(private editor: EditorCore) {
    this.lastVolume = this.editor.playback.getVolume();

    this.unsubscribers.push(
      this.editor.playback.subscribe(this.handlePlaybackChange),
      this.editor.timeline.subscribe(this.handleTimelineChange),
      this.editor.media.subscribe(this.handleTimelineChange),
      this.editor.playback.onSeek(this.handleSeek),
    );
  }

  dispose(): void {
    this.stopPlayback();
    for (const unsub of this.unsubscribers) {
      unsub();
    }

    this.unsubscribers = [];
    this.disposeSinks();
    this.preparationAbort.abort();
    this.preparationAbort = new AbortController();
    this.preparedClipBuffers.clear();
    this.decodedBuffers.clear();
    this.decodedBufferCharges.clear();
    this.preparedBufferCharges.clear();
    if (this.audioContext) {
      void this.audioContext.close();
      this.audioContext = null;
      this.masterGain = null;
    }
  }

  private handlePlaybackChange = (): void => {
    const isPlaying = this.editor.playback.getIsPlaying();
    const volume = this.editor.playback.getVolume();

    if (volume !== this.lastVolume) {
      this.lastVolume = volume;
      this.updateGain();
    }

    if (isPlaying !== this.lastIsPlaying) {
      this.lastIsPlaying = isPlaying;
      if (isPlaying) {
        void this.startPlayback({
          time: this.editor.playback.getCurrentTime() / TICKS_PER_SECOND,
        });
      } else {
        this.stopPlayback();
      }
    }
  };

  private handleSeek = (time: number): void => {
    if (this.editor.playback.getIsScrubbing()) {
      this.stopPlayback();
      return;
    }

    if (this.editor.playback.getIsPlaying()) {
      void this.startPlayback({ time: time / TICKS_PER_SECOND });
      return;
    }

    this.stopPlayback();
  };

  private handleTimelineChange = (): void => {
    this.disposeSinks();
    this.preparationAbort.abort();
    this.preparationAbort = new AbortController();
    this.preparedClipBuffers.clear();
    this.decodedBuffers.clear();
    // The cleared buffers' charges are returned to the lifetime budget
    // before the ledgers reset; the budget itself survives.
    if (this.audioBudget) {
      for (const bytes of this.decodedBufferCharges.values()) {
        this.audioBudget.uncharge({ bytes });
      }

      for (const bytes of this.preparedBufferCharges.values()) {
        this.audioBudget.uncharge({ bytes });
      }
    }

    this.decodedBufferCharges.clear();
    this.preparedBufferCharges.clear();

    if (!this.editor.playback.getIsPlaying()) return;

    void this.startPlayback({
      time: this.editor.playback.getCurrentTime() / TICKS_PER_SECOND,
    });
  };

  private ensureAudioContext(): AudioContext | null {
    if (this.audioContext) return this.audioContext;
    if (typeof window === "undefined") return null;

    this.audioContext = createAudioContext();
    const { input } = createAudioMasteringChain({
      audioContext: this.audioContext,
      destination: this.audioContext.destination,
    });
    this.masterGain = input;
    this.masterGain.gain.value = this.lastVolume;
    return this.audioContext;
  }

  private updateGain(): void {
    if (!this.masterGain) return;
    this.masterGain.gain.value = this.lastVolume;
  }

  private getPlaybackTime(): number {
    if (!this.audioContext) return this.playbackStartTime;
    const elapsed = this.audioContext.currentTime - this.playbackStartContextTime;
    return this.playbackStartTime + elapsed;
  }

  private async startPlayback({ time }: { time: number }): Promise<void> {
    const audioContext = this.ensureAudioContext();
    if (!audioContext) return;

    this.stopPlayback();
    this.playbackSessionId++;
    this.playbackLatencyCompensationSeconds = 0;
    // Drop cached sinks/inputs: they retain the PREVIOUS clips' Files
    // (BlobSource), and after a re-fetch they would also STREAM STALE
    // bytes from the old File. stopPlayback already asked every
    // iterator to return, so no NEW consumer reads the old sinks.
    // This is a SOURCE-SCOPE ownership transfer, not a physical
    // lifetime proof: iterator.return() is async (void) and an
    // in-flight decode may still hold its source briefly - that
    // working set stays covered by the budget's admission reservations
    // until the operation settles. Rebuilding a sink on next use is a
    // metadata read, not a decode.
    this.disposeSinks();

    const tracks = this.editor.scenes.getActiveScene().tracks;
    const mediaAssets = this.editor.media.getAssets();
    const duration = this.editor.timeline.getTotalDuration();

    if (duration <= 0) return;

    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    // ONE lifetime budget for this manager (never rotated - see the
    // field comment). Library fetch bytes settle into it, decodes and
    // retimes reserve/charge against it, cache clears uncharge it.
    this.audioBudget ??= new AudioWorkingSet();
    const budget = this.audioBudget;
    const sessionId = this.playbackSessionId;
    try {
      // Transfer ownership of the previous clips EXACTLY ONCE (HIS v2
      // review): detach the array BEFORE uncharging, so overlapping
      // starts (seek while collecting) and failure retries can never
      // uncharge the same tags twice - a double uncharge subtracts
      // OTHER live charges. Sinks were disposed above, so no new
      // streaming consumer reads the detached Files; any async
      // consumer still settling holds budget-admitted working set.
      const previousClips = this.clips;
      this.clips = [];
      for (const clip of previousClips) {
        if (clip.chargedFetchBytes) budget.uncharge({ bytes: clip.chargedFetchBytes });
      }

      const collected = await collectAudioClips({ tracks, mediaAssets, budget });
      if (sessionId !== this.playbackSessionId) {
        // Superseded while collecting: do not adopt stale clips, and
        // return THEIR settled fetch bytes to the budget.
        for (const clip of collected) {
          if (clip.chargedFetchBytes) budget.uncharge({ bytes: clip.chargedFetchBytes });
        }

        return;
      }

      this.clips = collected;
    } catch (error) {
      // Explicit failure, never silent audio loss (HIS v19): a
      // memory-bound refusal while collecting timeline audio STOPS
      // playback with a clear user-visible error instead of playing
      // without clips. A superseded session must not pause or toast
      // over a NEWER one.
      console.error("Audio playback stopped: the timeline's audio exceeds the memory bound:", error);
      if (sessionId === this.playbackSessionId && this.editor.playback.getIsPlaying()) {
        toast.error("Audio playback stopped", {
          description: "This timeline's audio needs more memory than the playback limit allows.",
        });
        this.editor.playback.pause();
      }

      return;
    }

    if (!this.editor.playback.getIsPlaying()) return;

    this.playbackStartTime = time;
    this.playbackStartContextTime = audioContext.currentTime;

    this.scheduleUpcomingClips();

    if (typeof window !== "undefined") {
      this.scheduleTimer = window.setInterval(() => {
        this.scheduleUpcomingClips();
      }, this.scheduleIntervalMs);
    }
  }

  private scheduleUpcomingClips(): void {
    if (!this.editor.playback.getIsPlaying()) return;

    const currentTime = this.getPlaybackTime();
    const windowEnd = currentTime + this.lookaheadSeconds;

    for (const clip of this.clips) {
      if (clip.muted) continue;
      if (this.activeClipIds.has(clip.id)) continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= currentTime) continue;
      if (clip.startTime > windowEnd) continue;

      this.activeClipIds.add(clip.id);
      if (this.shouldUsePreparedClipBuffer({ clip })) {
        void this.schedulePreparedClip({
          clip,
          startTime: currentTime,
          sessionId: this.playbackSessionId,
        });
      } else {
        void this.runClipIterator({
          clip,
          startTime: currentTime,
          sessionId: this.playbackSessionId,
        });
      }
    }
  }

  private stopPlayback(): void {
    if (this.scheduleTimer && typeof window !== "undefined") {
      window.clearInterval(this.scheduleTimer);
    }

    this.scheduleTimer = null;

    for (const iterator of this.clipIterators.values()) {
      void iterator.return();
    }

    this.clipIterators.clear();
    this.activeClipIds.clear();

    for (const source of this.queuedSources) {
      try {
        source.stop();
      } catch {}

      source.disconnect();
    }

    this.queuedSources.clear();
  }

  private async runClipIterator({
    clip,
    startTime,
    sessionId,
  }: {
    clip: AudioClipSource;
    startTime: number;
    sessionId: number;
  }): Promise<void> {
    const audioContext = this.ensureAudioContext();
    if (!audioContext) return;

    const sink = await this.getAudioSink({ clip });
    if (!sink || !this.editor.playback.getIsPlaying()) return;
    if (sessionId !== this.playbackSessionId) return;

    const clipStart = clip.startTime;
    const clipEnd = clip.startTime + clip.duration;
    const playbackTimeAfterSinkReady = this.getPlaybackTime();
    const iteratorStartTime = Math.max(startTime, clipStart, playbackTimeAfterSinkReady);
    if (iteratorStartTime >= clipEnd) {
      return;
    }

    const sourceStartTime =
      clip.trimStart +
      getSourceTimeAtClipTime({
        clipTime: iteratorStartTime - clip.startTime,
        retime: clip.retime,
      });

    // Streamed playback retains each decoded chunk in its
    // AudioBufferSourceNode until the "ended" event. The per-clip
    // catch-up throttle keeps ROUGHLY ~1s of audio ahead per clip, but
    // chunk sizes are decoder-chosen and there is no aggregate byte
    // bound across concurrently active clips. That transient window is
    // NOT charged to the budget: it is an acknowledged unresolved
    // guarantee, not a claimed bound.
    const iterator = sink.buffers(sourceStartTime);
    this.clipIterators.set(clip.id, iterator);
    let consecutiveDroppedBufferCount = 0;

    for await (const { buffer, timestamp } of iterator) {
      if (!this.editor.playback.getIsPlaying()) return;
      if (sessionId !== this.playbackSessionId) return;

      const timelineTime =
        clip.startTime +
        getClipTimeAtSourceTime({
          sourceTime: timestamp - clip.trimStart,
          retime: clip.retime,
        });
      if (timelineTime >= clipEnd) break;

      const node = audioContext.createBufferSource();
      node.buffer = buffer;
      if (clip.retime) {
        node.playbackRate.value = clampRetimeRate({ rate: clip.retime.rate });
      }

      const clipGain = audioContext.createGain();
      clipGain.gain.value = clip.volume;
      node.connect(clipGain);
      clipGain.connect(this.masterGain ?? audioContext.destination);

      const startTimestamp =
        this.playbackStartContextTime +
        this.playbackLatencyCompensationSeconds +
        (timelineTime - this.playbackStartTime);

      if (startTimestamp >= audioContext.currentTime) {
        node.start(startTimestamp);
        consecutiveDroppedBufferCount = 0;
      } else {
        const offset = audioContext.currentTime - startTimestamp;
        if (offset < buffer.duration) {
          node.start(audioContext.currentTime, offset);
          consecutiveDroppedBufferCount = 0;
        } else {
          consecutiveDroppedBufferCount += 1;
          if (consecutiveDroppedBufferCount >= 5) {
            const nextCompensationSeconds = Math.max(
              this.playbackLatencyCompensationSeconds,
              Math.min(0.25, offset + 0.01),
            );
            if (nextCompensationSeconds > this.playbackLatencyCompensationSeconds + 0.001) {
              this.playbackLatencyCompensationSeconds = nextCompensationSeconds;
            }

            const resyncStartTime = this.getPlaybackTime();
            this.clipIterators.delete(clip.id);
            void this.runClipIterator({
              clip,
              startTime: resyncStartTime,
              sessionId,
            });
            return;
          }

          continue;
        }
      }

      this.queuedSources.add(node);
      node.addEventListener("ended", () => {
        node.disconnect();
        clipGain.disconnect();
        this.queuedSources.delete(node);
      });

      const aheadTime = timelineTime - this.getPlaybackTime();
      if (aheadTime >= 1) {
        await this.waitUntilCaughtUp({ timelineTime, targetAhead: 1 });
        if (sessionId !== this.playbackSessionId) return;
      }
    }

    this.clipIterators.delete(clip.id);
    // don't remove from activeClipIds - prevents scheduler from restarting this clip
    // the set is cleared on stopPlayback anyway
  }

  private async schedulePreparedClip({
    clip,
    startTime,
    sessionId,
  }: {
    clip: AudioClipSource;
    startTime: number;
    sessionId: number;
  }): Promise<void> {
    const audioContext = this.ensureAudioContext();
    if (!audioContext) return;

    // Capture this operation's cancellation signal so a stale rejection
    // is recognized below (the controller is REPLACED on timeline
    // changes; reading it lazily would lie about this operation).
    const opSignal = this.preparationAbort.signal;
    let buffer: AudioBuffer | null;
    try {
      buffer = await this.getPreparedClipBuffer({ clip });
    } catch (error) {
      // A canceled or superseded preparation is normal lifecycle
      // (timeline edit, seek, stop) - never an error surface, and it
      // must not pause or toast over a NEWER playback session.
      if (opSignal.aborted || sessionId !== this.playbackSessionId) return;
      // Explicit failure, never silent audio loss (HIS v19): a clip
      // whose audio cannot be decoded/prepared within the memory bound
      // STOPS playback with a user-visible error. Swallowing this to
      // null would play the timeline with the clip's sound silently
      // missing.
      console.error(`Audio playback stopped: failed to prepare audio for clip ${clip.id}:`, error);
      toast.error("Audio playback stopped", {
        description: "A clip's audio could not be prepared within the playback memory limit.",
      });
      this.editor.playback.pause();
      return;
    }

    if (!buffer || !this.editor.playback.getIsPlaying()) return;
    if (sessionId !== this.playbackSessionId) return;

    const clipStart = clip.startTime;
    const clipEnd = clip.startTime + clip.duration;
    const playbackTimeAfterReady = this.getPlaybackTime();
    const effectiveStartTime = Math.max(startTime, clipStart, playbackTimeAfterReady);
    if (effectiveStartTime >= clipEnd) {
      return;
    }

    const node = audioContext.createBufferSource();
    node.buffer = buffer;
    const clipGain = audioContext.createGain();
    node.connect(clipGain);
    clipGain.connect(this.masterGain ?? audioContext.destination);

    const startTimestamp =
      this.playbackStartContextTime +
      this.playbackLatencyCompensationSeconds +
      (effectiveStartTime - this.playbackStartTime);
    const clipOffset = effectiveStartTime - clipStart;
    let actualStartTimestamp = startTimestamp;
    let actualClipOffset = clipOffset;

    if (startTimestamp >= audioContext.currentTime) {
      node.start(startTimestamp, clipOffset);
    } else {
      const lateOffset = audioContext.currentTime - startTimestamp;
      actualStartTimestamp = audioContext.currentTime;
      actualClipOffset = clipOffset + lateOffset;
      node.start(actualStartTimestamp, actualClipOffset);
    }

    this.scheduleClipGainAutomation({
      audioContext,
      clip,
      clipGain,
      startTimestamp: actualStartTimestamp,
      startLocalTime: actualClipOffset,
    });

    this.queuedSources.add(node);
    node.addEventListener("ended", () => {
      node.disconnect();
      clipGain.disconnect();
      this.queuedSources.delete(node);
    });
  }

  private waitUntilCaughtUp({
    timelineTime,
    targetAhead,
  }: {
    timelineTime: number;
    targetAhead: number;
  }): Promise<void> {
    return new Promise((resolve) => {
      const checkInterval = setInterval(() => {
        if (!this.editor.playback.getIsPlaying()) {
          clearInterval(checkInterval);
          resolve();
          return;
        }

        const playbackTime = this.getPlaybackTime();
        if (timelineTime - playbackTime < targetAhead) {
          clearInterval(checkInterval);
          resolve();
        }
      }, 100);
    });
  }

  private disposeSinks(): void {
    for (const iterator of this.clipIterators.values()) {
      void iterator.return();
    }

    this.clipIterators.clear();
    this.activeClipIds.clear();

    for (const input of this.inputs.values()) {
      input.dispose();
    }

    this.inputs.clear();
    this.sinks.clear();
  }

  private shouldUsePreparedClipBuffer({ clip }: { clip: AudioClipSource }): boolean {
    return (
      this.hasCurveRetime({ clip }) ||
      hasAnimatedVolume({ element: clip.timelineElement }) ||
      shouldMaintainPitch({
        rate: clip.retime?.rate ?? 1,
        maintainPitch: clip.retime?.maintainPitch,
      })
    );
  }

  private hasCurveRetime({ clip }: { clip: AudioClipSource }): boolean {
    const mode = (clip.retime as { mode?: unknown } | undefined)?.mode;
    return mode === "curve";
  }

  private scheduleClipGainAutomation({
    audioContext,
    clip,
    clipGain,
    startTimestamp,
    startLocalTime,
  }: {
    audioContext: AudioContext;
    clip: AudioClipSource;
    clipGain: GainNode;
    startTimestamp: number;
    startLocalTime: number;
  }): void {
    clipGain.gain.cancelScheduledValues(startTimestamp);
    clipGain.gain.setValueAtTime(clip.volume, startTimestamp);

    if (!hasAnimatedVolume({ element: clip.timelineElement })) {
      return;
    }

    const points = buildAudioGainAutomation({
      element: clip.timelineElement,
      fromLocalTime: startLocalTime,
      toLocalTime: clip.duration,
    });

    if (points.length === 0) {
      return;
    }

    clipGain.gain.setValueAtTime(points[0].gain, startTimestamp);
    for (let index = 1; index < points.length; index++) {
      const point = points[index];
      const pointTimestamp = startTimestamp + (point.localTime - startLocalTime);
      if (pointTimestamp < audioContext.currentTime) {
        continue;
      }

      clipGain.gain.linearRampToValueAtTime(point.gain, pointTimestamp);
    }
  }

  private buildPreparedClipCacheKey({ clip }: { clip: AudioClipSource }): string {
    return JSON.stringify({
      id: clip.id,
      sourceKey: clip.sourceKey,
      startTime: clip.startTime,
      duration: clip.duration,
      trimStart: clip.trimStart,
      trimEnd: clip.trimEnd,
      retime: clip.retime ?? null,
    });
  }

  private async getPreparedClipBuffer({ clip }: { clip: AudioClipSource }): Promise<AudioBuffer | null> {
    const cacheKey = this.buildPreparedClipCacheKey({ clip });
    const existing = this.preparedClipBuffers.get(cacheKey);
    if (existing) {
      return existing;
    }

    const signal = this.preparationAbort.signal;
    // Definite-assignment: the async body reads `promise` only after
    // its first await, which is after the assignment below completes.
    let promise!: Promise<AudioBuffer | null>;
    promise = (async () => {
      const audioContext = this.ensureAudioContext();
      if (!audioContext) {
        return null;
      }

      const decodedBuffer = await this.getDecodedBuffer({ clip });
      if (!decodedBuffer) {
        return null;
      }

      const prepared = await renderRetimedBuffer({
        audioContext,
        sourceBuffer: decodedBuffer,
        trimStart: clip.trimStart,
        clipDuration: clip.duration,
        retime: clip.retime,
        maintainPitch: clip.retime?.maintainPitch === true,
        signal,
        // The retime transient working set charges the SAME session
        // budget as fetches and decodes (HIS v19 defect 3).
        budget: this.audioBudget ?? undefined,
      });

      // The RETAINED prepared buffer stays alive in this cache, so its
      // real bytes charge the session budget for as long as the cache
      // entry lives (re-admitted by the next session, released when
      // the cache is cleared). Only charge if this entry is still the
      // live one - a timeline change may have cleared the cache while
      // the retime was in flight.
      if (this.preparedClipBuffers.get(cacheKey) === promise) {
        const bytes = prepared.length * prepared.numberOfChannels * 4;
        try {
          this.audioBudget?.charge({ bytes, label: `prepared clip audio ${clip.id}` });
        } catch (error) {
          this.preparedClipBuffers.delete(cacheKey);
          throw error;
        }

        this.preparedBufferCharges.set(cacheKey, bytes);
      }

      return prepared;
    })();

    this.preparedClipBuffers.set(cacheKey, promise);
    // A rejected preparation must not stay cached: evict it so a later
    // play retries instead of replaying the same rejection forever.
    promise.catch(() => {
      if (this.preparedClipBuffers.get(cacheKey) === promise) {
        this.preparedClipBuffers.delete(cacheKey);
      }
    });
    return promise;
  }

  private async getDecodedBuffer({ clip }: { clip: AudioClipSource }): Promise<AudioBuffer | null> {
    const existing = this.decodedBuffers.get(clip.sourceKey);
    if (existing) {
      return existing;
    }

    // Definite-assignment: same deferred-read pattern as above.
    let promise!: Promise<AudioBuffer | null>;
    promise = (async () => {
      const decoded = await this.decodeClipBuffer({ clip });
      if (decoded && this.decodedBuffers.get(clip.sourceKey) === promise) {
        // The RETAINED decoded buffer stays alive in this cache across
        // sessions, so its real bytes charge the CURRENT session
        // budget (which may have rotated while the decode was in
        // flight) and are recorded for re-admission by future
        // sessions. The identity check guarantees a buffer whose
        // cache entry was cleared mid-decode is never charged.
        const bytes = decoded.length * decoded.numberOfChannels * 4;
        try {
          this.audioBudget?.charge({ bytes, label: `decoded clip audio ${clip.id}` });
        } catch (error) {
          this.decodedBuffers.delete(clip.sourceKey);
          throw error;
        }

        this.decodedBufferCharges.set(clip.sourceKey, bytes);
      }

      return decoded;
    })();
    this.decodedBuffers.set(clip.sourceKey, promise);
    // A rejected decode must not stay cached (see above).
    promise.catch(() => {
      if (this.decodedBuffers.get(clip.sourceKey) === promise) {
        this.decodedBuffers.delete(clip.sourceKey);
      }
    });
    return promise;
  }

  private async decodeClipBuffer({ clip }: { clip: AudioClipSource }): Promise<AudioBuffer | null> {
    const audioContext = this.ensureAudioContext();
    if (!audioContext) {
      return null;
    }

    // Bounded decode through the ONE shared implementation (HIS v19
    // defect 3): the playback path no longer keeps its own unfenced
    // sink-accumulation/copy/resample decode. The session budget admits
    // an up-front reservation over the compressed source size; the
    // shared decode's native-metadata probe replaces it with the
    // MEASURED peak (compressed + retained chunks + channel copies +
    // native buffer + resampled output + bounded decoder allowance)
    // BEFORE any PCM allocation, and re-measures during streaming.
    // Capture THIS operation's abort signal at entry (HIS v19 review):
    // handleTimelineChange REPLACES preparationAbort, so reading
    // `this.preparationAbort.signal` lazily would let an old decode
    // observe the NEW controller's false and keep running after its
    // own cancellation.
    const opSignal = this.preparationAbort.signal;
    const label = clip.timelineElement.name ?? clip.id;
    const budget = this.audioBudget;
    let currentReservation = Math.max(1, clip.file.size);
    budget?.reserve({ bytes: currentReservation, label });
    const onMeasured = (measured: number): void => {
      budget?.replaceReservation({
        oldBytes: currentReservation,
        newBytes: measured,
        label,
      });
      currentReservation = measured;
    };

    let decoded: AudioBuffer | null;
    try {
      decoded = await decodeFileAudioBuffer({
        file: clip.file,
        audioContext,
        label,
        requireDecodable: false,
        onMeasured,
        onCancel: () => opSignal.aborted,
      });
    } catch (error) {
      // Release ONLY this decode's admitted reservation, then
      // propagate: the caller's explicit-failure policy stops
      // playback rather than silently dropping the sound, and the
      // cache wrapper evicts the rejected entry.
      budget?.release({ bytes: currentReservation });
      throw error;
    }

    budget?.release({ bytes: currentReservation });
    return decoded;
  }

  private async getAudioSink({ clip }: { clip: AudioClipSource }): Promise<AudioBufferSink | null> {
    const existingSink = this.sinks.get(clip.sourceKey);
    if (existingSink) return existingSink;

    try {
      const input = new Input({
        source: new BlobSource(clip.file),
        formats: ALL_FORMATS,
      });
      const audioTrack = await input.getPrimaryAudioTrack();
      if (!audioTrack) {
        input.dispose();
        return null;
      }

      const sink = new AudioBufferSink(audioTrack);
      this.inputs.set(clip.sourceKey, input);
      this.sinks.set(clip.sourceKey, sink);
      return sink;
    } catch (error) {
      console.warn("Failed to initialize audio sink:", error);
      return null;
    }
  }
}
