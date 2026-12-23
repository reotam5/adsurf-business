// Bundler resolves eventemitter3's ESM build, whose named export is the
// class; this module is browser-only (the server never imports the renderer).
import { EventEmitter } from "eventemitter3";
import { VED_MAX_RENDER_FRAMES } from "../../platform/ved-render-bounds.js";

import {
  Output,
  Mp4OutputFormat,
  WebMOutputFormat,
  BufferTarget,
  type Target,
  CanvasSource,
  AudioBufferSource,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_HIGH,
  QUALITY_VERY_HIGH,
} from "mediabunny";
import type { FrameRate } from "opencut-wasm";
import { mediaTimeToSeconds } from "opencut-wasm";
import { TICKS_PER_SECOND } from "../../wasm/index.js";
import { frameRateToFloat } from "../../fps/utils.js";
import type { RootNode } from "./nodes/root-node.js";
import type { ExportFormat, ExportQuality } from "../../export/index.js";
import { CanvasRenderer } from "./canvas-renderer.js";
import { withExportSession } from "./frame-transaction.js";

type ExportParams = {
  width: number;
  height: number;
  fps: FrameRate;
  format: ExportFormat;
  quality: ExportQuality;
  /** Optional mux target override (headless bounded spool); defaults to
   *  an in-memory BufferTarget for the interactive browser export. */
  targetFactory?: () => Target;
  shouldIncludeAudio?: boolean;
  audioBuffer?: AudioBuffer;
};

const qualityMap = {
  low: QUALITY_LOW,
  medium: QUALITY_MEDIUM,
  high: QUALITY_HIGH,
  very_high: QUALITY_VERY_HIGH,
};

export type SceneExporterEvents = {
  progress: [progress: number];
  complete: [buffer: ArrayBuffer];
  error: [error: Error];
  cancelled: [];
};

export class SceneExporter extends EventEmitter<SceneExporterEvents> {
  private renderer: CanvasRenderer;

  private format: ExportFormat;

  private quality: ExportQuality;

  private shouldIncludeAudio: boolean;

  private audioBuffer?: AudioBuffer;

  private isCancelled = false;

  private targetFactory?: () => Target;

  constructor({ width, height, fps, format, quality, shouldIncludeAudio, audioBuffer, targetFactory }: ExportParams) {
    super();
    this.renderer = new CanvasRenderer({
      width,
      height,
      fps,
      exportFrames: true,
    });

    this.format = format;
    this.quality = quality;
    this.shouldIncludeAudio = shouldIncludeAudio ?? false;
    this.audioBuffer = audioBuffer;
    // Optional bounded-output target (HIS v10 point 10): the headless
    // render page injects an OPFS StreamTarget so the muxed bytes are
    // disk-backed; the interactive browser export keeps BufferTarget.
    this.targetFactory = targetFactory;
  }

  cancel(): void {
    this.isCancelled = true;
  }

  async export({ rootNode }: { rootNode: RootNode }): Promise<ArrayBuffer | null> {
    return withExportSession(async () => {
      const fps = this.renderer.fps;
      const fpsFloat = frameRateToFloat(fps);
      const ticksPerFrame = Math.round((TICKS_PER_SECOND * fps.denominator) / fps.numerator);
      const frameCount = Math.floor(rootNode.duration / ticksPerFrame);
      // Render-time frame cap (HIS v10 point 1): enqueue/claim reject
      // over-bound inputs, and THIS is the last gate on the actual render
      // path - VED_MAX_RENDER_FRAMES is enforced where frames are counted,
      // never just at the queue boundary.
      if (frameCount > VED_MAX_RENDER_FRAMES) {
        throw new Error(`frame_bound: ${frameCount} frames exceeds the ${VED_MAX_RENDER_FRAMES} frame render bound`);
      }

      const outputFormat = this.format === "webm" ? new WebMOutputFormat() : new Mp4OutputFormat();

      const output = new Output({
        format: outputFormat,
        target: this.targetFactory?.() ?? new BufferTarget(),
      });

      const videoSource = new CanvasSource(this.renderer.getOutputCanvas(), {
        codec: this.format === "webm" ? "vp9" : "avc",
        bitrate: qualityMap[this.quality],
      });

      output.addVideoTrack(videoSource, { frameRate: fpsFloat });

      let audioSource: AudioBufferSource | null = null;
      if (this.shouldIncludeAudio && this.audioBuffer) {
        let audioCodec: "aac" | "opus" = this.format === "webm" ? "opus" : "aac";

        if (audioCodec === "aac" && typeof AudioEncoder !== "undefined") {
          const { supported } = await AudioEncoder.isConfigSupported({
            codec: "mp4a.40.2",
            sampleRate: this.audioBuffer.sampleRate,
            numberOfChannels: this.audioBuffer.numberOfChannels,
            bitrate: 192000,
          });
          if (!supported) audioCodec = "opus";
        }

        audioSource = new AudioBufferSource({
          codec: audioCodec,
          bitrate: qualityMap[this.quality],
        });
        output.addAudioTrack(audioSource);
      }

      await output.start();

      if (audioSource && this.audioBuffer) {
        await audioSource.add(this.audioBuffer);
        audioSource.close();
      }

      for (let i = 0; i < frameCount; i++) {
        if (this.isCancelled) {
          await output.cancel();
          this.emit("cancelled");
          return null;
        }

        const timeTicks = i * ticksPerFrame;
        const timeSeconds = mediaTimeToSeconds({ time: timeTicks });
        await this.renderer.render({ node: rootNode, time: timeTicks });
        await videoSource.add(timeSeconds, 1 / fpsFloat);

        this.emit("progress", i / frameCount);
      }

      if (this.isCancelled) {
        await output.cancel();
        this.emit("cancelled");
        return null;
      }

      videoSource.close();
      await output.finalize();
      this.emit("progress", 1);

      // External target (bounded OPFS spool): the bytes live where the
      // factory put them; the caller owns retrieval. Signal success with
      // an EMPTY buffer - distinguishable from the failure null, and the
      // byte length is never materialized in page memory.
      if (this.targetFactory) {
        this.emit("complete", new ArrayBuffer(0));
        return new ArrayBuffer(0);
      }

      const buffer = (output.target as BufferTarget).buffer;
      if (!buffer) {
        this.emit("error", new Error("Failed to export video"));
        return null;
      }

      this.emit("complete", buffer);
      return buffer;
    });
  }
}
