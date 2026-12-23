import { ensureAllBundledFontsReady } from "../../fonts/bundled-fonts.js";
import type { FrameRate } from "opencut-wasm";
import type { AnyBaseNode } from "./nodes/base-node.js";
import { createCanvasSurface } from "./canvas-utils.js";
import { buildFrameDescriptor } from "./compositor/frame-descriptor.js";
import { wasmCompositor } from "./compositor/wasm-compositor.js";
import { resolveRenderTree } from "./resolve.js";
import { withSharedRenderFrame } from "./frame-transaction.js";
import { measureSpanAsync, measureSpanSync, onRenderPerfFrameComplete } from "../../diagnostics/render-perf.js";

export type CanvasRendererParams = {
  width: number;
  height: number;
  fps: FrameRate;
  exportFrames?: boolean;
};

export class CanvasRenderer {
  canvas: OffscreenCanvas;

  context: OffscreenCanvasRenderingContext2D;

  width: number;

  height: number;

  fps: FrameRate;

  private readonly exportFrames: boolean;

  private outputCanvas: HTMLCanvasElement | null = null;

  constructor({ width, height, fps, exportFrames = false }: CanvasRendererParams) {
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.exportFrames = exportFrames;

    const surface = createCanvasSurface({ width, height });
    this.canvas = surface.canvas;
    this.context = surface.context;
  }

  getOutputCanvas(): HTMLCanvasElement {
    if (!this.outputCanvas) {
      this.outputCanvas = document.createElement("canvas");
      this.outputCanvas.width = this.width;
      this.outputCanvas.height = this.height;
    }

    return this.outputCanvas;
  }

  setSize({ width, height }: { width: number; height: number }) {
    this.width = width;
    this.height = height;
    if (this.outputCanvas) {
      this.outputCanvas.width = width;
      this.outputCanvas.height = height;
    }

    const surface = createCanvasSurface({ width, height });
    this.canvas = surface.canvas;
    this.context = surface.context;
  }

  async render({ node, time }: { node: AnyBaseNode; time: number }) {
    return withSharedRenderFrame(
      async () => {
        await ensureAllBundledFontsReady();
        await measureSpanAsync({
          name: "resolve",
          fn: () => resolveRenderTree({ node, renderer: this, time }),
        });
        const { frame, textures } = await measureSpanAsync({
          name: "buildFrame",
          fn: () => buildFrameDescriptor({ node, renderer: this }),
        });
        wasmCompositor.ensureInitialized({
          width: this.width,
          height: this.height,
        });
        measureSpanSync({
          name: "syncTextures",
          fn: () => wasmCompositor.syncTextures(textures),
        });
        measureSpanSync({
          name: "renderFrame",
          fn: () => wasmCompositor.render(frame),
        });
        // Capture before releasing the singleton. Export, snapshots and preview
        // read an instance-owned canvas, never another renderer's current frame.
        const output = this.getOutputCanvas();
        const context = output.getContext("2d");
        if (!context) throw new Error("Renderer output context unavailable");
        context.clearRect(0, 0, output.width, output.height);
        context.drawImage(wasmCompositor.getCanvas(), 0, 0, output.width, output.height);
      },
      { exportFrame: this.exportFrames },
    );
  }

  async renderToCanvas({
    node,
    time,
    targetCanvas,
  }: {
    node: AnyBaseNode;
    time: number;
    targetCanvas: HTMLCanvasElement;
  }) {
    await this.render({ node, time });

    const ctx = targetCanvas.getContext("2d");
    if (!ctx) {
      throw new Error("Failed to get target canvas context");
    }

    measureSpanSync({
      name: "drawImage",
      fn: () => ctx.drawImage(this.getOutputCanvas(), 0, 0, targetCanvas.width, targetCanvas.height),
    });
    onRenderPerfFrameComplete();
  }
}
