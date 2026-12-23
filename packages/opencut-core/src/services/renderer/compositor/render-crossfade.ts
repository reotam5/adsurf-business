import { collectCrossfadeGroup } from "./crossfade-group.js";
import type { FrameDescriptor, FrameItemDescriptor } from "./types.js";

export type CrossfadeBackend = {
  render: (items: FrameItemDescriptor[]) => void;
  source: () => HTMLCanvasElement;
  createCanvas: () => OffscreenCanvas;
  upload: (id: string, canvas: OffscreenCanvas) => void;
  release: (id: string) => void;
};

export function renderCrossfadeFrame(frame: FrameDescriptor, backend: CrossfadeBackend): void {
  const temporaryIds = new Set<string>();
  let canvas: OffscreenCanvas | null = null;
  let items: FrameItemDescriptor[] = [];
  try {
    for (let i = 0; i < frame.items.length; i++) {
      const group = collectCrossfadeGroup(frame.items, i);
      if (!group) {
        items.push(frame.items[i]);
        continue;
      }

      canvas ??= backend.createCanvas();
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Crossfade mixing context unavailable");
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, frame.width, frame.height);
      backend.render([...items, ...group.outgoing]);
      ctx.globalAlpha = 1 - group.progress;
      ctx.drawImage(backend.source(), 0, 0);
      backend.render([...items, ...group.incoming]);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = group.progress;
      ctx.drawImage(backend.source(), 0, 0);
      const id = `ved:dissolve:${i}`;
      // Own the id before upload, including partial-upload failures.
      temporaryIds.add(id);
      backend.upload(id, canvas);
      for (const oldId of temporaryIds)
        if (oldId !== id) {
          backend.release(oldId);
          temporaryIds.delete(oldId);
        }
      items = [
        {
          type: "layer",
          textureId: id,
          transform: {
            centerX: frame.width / 2,
            centerY: frame.height / 2,
            width: frame.width,
            height: frame.height,
            rotationDegrees: 0,
            flipX: false,
            flipY: false,
          },
          opacity: 1,
          blendMode: "normal",
          effectPassGroups: [],
          mask: null,
        },
      ];
      i = group.end;
    }

    backend.render(items);
  } finally {
    for (const id of temporaryIds) backend.release(id);
  }
}
