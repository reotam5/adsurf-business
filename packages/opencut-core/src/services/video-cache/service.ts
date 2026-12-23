import { Input, ALL_FORMATS, BlobSource, CanvasSink, type WrappedCanvas } from "mediabunny";

interface VideoSinkData {
  input: Input;
  sink: CanvasSink;
  iterator: AsyncGenerator<WrappedCanvas, void, unknown> | null;
  currentFrame: WrappedCanvas | null;
  nextFrame: WrappedCanvas | null;
  lastTime: number;
  prefetching: boolean;
  prefetchPromise: Promise<void> | null;
}

export class VideoCache {
  private sinks = new Map<string, VideoSinkData>();

  private initPromises = new Map<string, Promise<void>>();

  private frameChain = new Map<string, Promise<unknown>>();

  private seekGenerations = new Map<string, number>();

  private lifecycleTokens = new Map<string, object>();

  private pendingInputs = new Map<string, { token: object; input: Input }>();

  private disposedInputs = new WeakSet<Input>();

  private disposeInput(input: Input): void {
    if (!this.disposedInputs.has(input)) {
      this.disposedInputs.add(input);
      input.dispose();
    }
  }

  private allKeys(): Set<string> {
    return new Set([
      ...this.sinks.keys(),
      ...this.initPromises.keys(),
      ...this.frameChain.keys(),
      ...this.seekGenerations.keys(),
      ...this.lifecycleTokens.keys(),
      ...this.pendingInputs.keys(),
    ]);
  }

  retainConsumers(consumers: Array<{ mediaId: string; consumerId?: string }>): void {
    const active = new Set(consumers.map(({ mediaId, consumerId }) => JSON.stringify([mediaId, consumerId ?? null])));
    for (const key of this.allKeys()) if (!active.has(key)) this.clearSink(key);
  }

  async getFrameAt({
    mediaId,
    consumerId,
    file,
    time,
  }: {
    mediaId: string;
    consumerId?: string;
    file: File;
    time: number;
  }): Promise<WrappedCanvas | null> {
    // Independent timeline consumers must not cancel each other's seeks.
    const cacheKey = JSON.stringify([mediaId, consumerId ?? null]);
    // Order seeks at request time, not after shared initialization settles.
    const generation = (this.seekGenerations.get(cacheKey) ?? 0) + 1;
    this.seekGenerations.set(cacheKey, generation);
    const token = await this.ensureSink({ mediaId: cacheKey, file });
    if (this.lifecycleTokens.get(cacheKey) !== token) return null;

    const sinkData = this.sinks.get(cacheKey);
    if (!sinkData) return null;

    const previous = this.frameChain.get(cacheKey) ?? Promise.resolve();
    const current = previous.then(async () => {
      if (this.lifecycleTokens.get(cacheKey) !== token) return null;
      if (this.seekGenerations.get(cacheKey) !== generation) {
        return sinkData.currentFrame ?? null;
      }

      const frame = await this.resolveFrame({ sinkData, time });
      return this.lifecycleTokens.get(cacheKey) === token ? frame : null;
    });
    this.frameChain.set(
      cacheKey,
      current.catch(() => {}),
    );
    return current;
  }

  private async resolveFrame({
    sinkData,
    time,
  }: {
    sinkData: VideoSinkData;
    time: number;
  }): Promise<WrappedCanvas | null> {
    if (sinkData.nextFrame && sinkData.nextFrame.timestamp <= time) {
      sinkData.currentFrame = sinkData.nextFrame;
      sinkData.nextFrame = null;
      this.startPrefetch({ sinkData });
    }

    if (sinkData.currentFrame && this.isFrameValid({ frame: sinkData.currentFrame, time })) {
      if (!sinkData.nextFrame && !sinkData.prefetching) {
        this.startPrefetch({ sinkData });
      }

      return sinkData.currentFrame;
    }

    if (sinkData.iterator && sinkData.currentFrame && time >= sinkData.lastTime && time < sinkData.lastTime + 2.0) {
      const frame = await this.iterateToTime({ sinkData, targetTime: time });
      if (frame) {
        if (!sinkData.nextFrame && !sinkData.prefetching) {
          this.startPrefetch({ sinkData });
        }

        return frame;
      }
    }

    const frame = await this.seekToTime({ sinkData, time });
    if (frame && !sinkData.nextFrame && !sinkData.prefetching) {
      this.startPrefetch({ sinkData });
    }

    return frame;
  }

  private isFrameValid({ frame, time }: { frame: WrappedCanvas; time: number }): boolean {
    return time >= frame.timestamp && time < frame.timestamp + frame.duration;
  }

  private async iterateToTime({
    sinkData,
    targetTime,
  }: {
    sinkData: VideoSinkData;
    targetTime: number;
  }): Promise<WrappedCanvas | null> {
    if (!sinkData.iterator) return null;

    try {
      while (true) {
        // Wait for any pending prefetch to finish before touching iterator
        if (sinkData.prefetching && sinkData.prefetchPromise) {
          await sinkData.prefetchPromise;
        }

        // Check if the nextFrame (which might have just arrived) is what we need
        if (
          sinkData.nextFrame &&
          sinkData.nextFrame.timestamp <= targetTime + 0.05 // Tolerance
        ) {
          sinkData.currentFrame = sinkData.nextFrame;
          sinkData.nextFrame = null;
        } else {
          const { value: frame, done } = await sinkData.iterator.next();

          if (done || !frame) break;

          sinkData.currentFrame = frame;
        }

        const frame = sinkData.currentFrame;
        if (!frame) break;

        sinkData.lastTime = frame.timestamp;

        if (this.isFrameValid({ frame, time: targetTime })) {
          return frame;
        }

        if (frame.timestamp > targetTime + 1.0) break;
      }
    } catch (error) {
      console.warn("Iterator failed, will restart:", error);
      sinkData.iterator = null;
    }

    return null;
  }

  private async seekToTime({
    sinkData,
    time,
  }: {
    sinkData: VideoSinkData;
    time: number;
  }): Promise<WrappedCanvas | null> {
    try {
      if (sinkData.prefetching && sinkData.prefetchPromise) {
        await sinkData.prefetchPromise;
      }

      if (sinkData.iterator) {
        await sinkData.iterator.return();
        sinkData.iterator = null;
      }

      sinkData.nextFrame = null;
      sinkData.iterator = sinkData.sink.canvases(time);
      sinkData.lastTime = time;

      // Fetch current frame
      const { value: frame } = await sinkData.iterator.next();

      if (frame) {
        sinkData.currentFrame = frame;
        this.startPrefetch({ sinkData });
        return frame;
      }
    } catch (error) {
      console.warn("Failed to seek video:", error);
    }

    return null;
  }

  private startPrefetch({ sinkData }: { sinkData: VideoSinkData }): void {
    if (sinkData.prefetching || !sinkData.iterator || sinkData.nextFrame) {
      return;
    }

    sinkData.prefetching = true;
    sinkData.prefetchPromise = this.prefetchNextFrame({ sinkData });
  }

  private async prefetchNextFrame({ sinkData }: { sinkData: VideoSinkData }): Promise<void> {
    if (!sinkData.iterator) {
      sinkData.prefetching = false;
      sinkData.prefetchPromise = null;
      return;
    }

    try {
      const { value: frame, done } = await sinkData.iterator.next();

      if (done || !frame) {
        sinkData.prefetching = false;
        sinkData.prefetchPromise = null;
        return;
      }

      sinkData.nextFrame = frame;
      sinkData.prefetching = false;
      sinkData.prefetchPromise = null;
    } catch (error) {
      console.warn("Prefetch failed:", error);
      sinkData.prefetching = false;
      sinkData.prefetchPromise = null;
      sinkData.iterator = null;
    }
  }

  private async ensureSink({ mediaId, file }: { mediaId: string; file: File }): Promise<object> {
    let token = this.lifecycleTokens.get(mediaId);
    if (token && this.sinks.has(mediaId)) return token;
    if (token && this.initPromises.has(mediaId)) {
      await this.initPromises.get(mediaId);
      return token;
    }

    token = {};
    this.lifecycleTokens.set(mediaId, token);
    const initPromise = this.initializeSink({ mediaId, file, token });
    this.initPromises.set(mediaId, initPromise);
    try {
      await initPromise;
      return token;
    } catch (error) {
      if (this.lifecycleTokens.get(mediaId) === token) this.clearSink(mediaId);
      throw error;
    } finally {
      if (this.initPromises.get(mediaId) === initPromise) this.initPromises.delete(mediaId);
    }
  }

  private async initializeSink({
    mediaId,
    file,
    token,
  }: {
    mediaId: string;
    file: File;
    token: object;
  }): Promise<void> {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    this.pendingInputs.set(mediaId, { token, input });
    let installed = false;
    try {
      const videoTrack = await input.getPrimaryVideoTrack();
      if (this.lifecycleTokens.get(mediaId) !== token) return;
      if (!videoTrack) throw new Error("No video track found");
      const canDecode = await videoTrack.canDecode();
      if (this.lifecycleTokens.get(mediaId) !== token) return;
      if (!canDecode) throw new Error("Video codec not supported for decoding");
      const sink = new CanvasSink(videoTrack, { poolSize: 3, fit: "contain" });
      this.sinks.set(mediaId, {
        input,
        sink,
        iterator: null,
        currentFrame: null,
        nextFrame: null,
        lastTime: -1,
        prefetching: false,
        prefetchPromise: null,
      });
      installed = true;
    } catch (error) {
      if (this.lifecycleTokens.get(mediaId) !== token) return;
      console.error(`Failed to initialize video sink for ${mediaId}:`, error);
      throw error;
    } finally {
      if (this.pendingInputs.get(mediaId)?.token === token) this.pendingInputs.delete(mediaId);
      if (!installed) this.disposeInput(input);
    }
  }

  clearVideo({ mediaId }: { mediaId: string }): void {
    const keys = this.allKeys();
    for (const key of keys) {
      if (JSON.parse(key)[0] === mediaId) this.clearSink(key);
    }
  }

  private clearSink(mediaId: string): void {
    this.lifecycleTokens.delete(mediaId);
    const pending = this.pendingInputs.get(mediaId);
    this.pendingInputs.delete(mediaId);
    if (pending) this.disposeInput(pending.input);
    const sinkData = this.sinks.get(mediaId);
    if (sinkData) {
      if (sinkData.iterator) {
        void sinkData.iterator.return().catch(() => {});
      }

      this.disposeInput(sinkData.input);
      this.sinks.delete(mediaId);
    }

    this.initPromises.delete(mediaId);
    this.frameChain.delete(mediaId);
    this.seekGenerations.delete(mediaId);
  }

  clearAll(): void {
    for (const mediaId of this.allKeys()) {
      this.clearSink(mediaId);
    }
  }

  getStats() {
    return {
      totalSinks: this.sinks.size,
      pendingInitializations: this.initPromises.size,
      activeSinks: Array.from(this.sinks.values()).filter((s) => s.iterator).length,
      cachedFrames: Array.from(this.sinks.values()).filter((s) => s.currentFrame).length,
    };
  }
}

export const videoCache = new VideoCache();
