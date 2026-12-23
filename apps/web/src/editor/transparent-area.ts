import { Canvas, Path, PencilBrush, Point, util, type FabricObject, type TEvent } from "fabric";

export type AreaPoint = { x: number; y: number };

// Closing and minimum area are measured in display pixels, independent of the
// native backing resolution or canvas zoom. Open lines never become cuts.
export function closedArea(points: AreaPoint[], pixelsPerUnit: number): boolean {
  if (points.length < 4 || !Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) return false;
  const first = points[0],
    last = points[points.length - 1];
  if (Math.hypot(first.x - last.x, first.y - last.y) * pixelsPerUnit > 14) return false;
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return false;
    area += a.x * b.y - b.x * a.y;
  }

  return (Math.abs(area) * pixelsPerUnit ** 2) / 2 >= 36;
}

// A filled destination-out object removes the background and all earlier
// annotations in the same ordered Fabric render. Later annotations are normal.
// No original pixels are mutated; undo drops/restores the serialized cut.
export function areaCut(points: AreaPoint[]): Path {
  const data = `M ${points.map((p) => `${p.x} ${p.y}`).join(" L ")} Z`;
  return new Path(data, {
    fill: "#000",
    stroke: null,
    fillRule: "evenodd",
    globalCompositeOperation: "destination-out",
    selectable: false,
    evented: false,
    objectCaching: false,
  });
}

export class TransparentAreaBrush extends PencilBrush {
  private draft: Point[] = [];

  constructor(
    canvas: Canvas,
    private scale: () => number,
    private state: (drawing: boolean, rejected?: boolean) => void,
    private externalPreview?: (points: AreaPoint[]) => void,
  ) {
    super(canvas);
  }

  get drawing() {
    return this.draft.length > 0;
  }

  cancel() {
    this.draft = [];
    this.canvas.clearContext(this.canvas.contextTop);
    this.externalPreview?.([]);
    this.state(false);
  }

  override onMouseDown(point: Point, { e }: TEvent) {
    if (!this.canvas._isMainEvent(e)) return;
    this.draft = [point.clone()];
    this.state(true);
    this.preview();
  }

  override onMouseMove(point: Point, { e }: TEvent) {
    if (!this.canvas._isMainEvent(e)) return;
    if (!this.draft.length) return;
    const prev = this.draft[this.draft.length - 1];
    if (prev.distanceFrom(point) * this.scale() < 1) return;
    // Native-sized images stay bounded even on long pointer gestures.
    if (this.draft.length < 16000) this.draft.push(point.clone());
    this.preview();
  }

  override onMouseUp({ e }: TEvent) {
    if (!this.canvas._isMainEvent(e)) return true;
    if (!this.draft.length) return false;
    const points = this.draft;
    const valid = closedArea(points, this.scale());
    this.cancel();
    if (valid) {
      this.canvas.add(areaCut(points));
      this.canvas.requestRenderAll();
    } else this.state(false, true);

    return false;
  }

  private preview() {
    if (this.externalPreview) {
      this.externalPreview(this.draft);
      return;
    }

    const ctx = this.canvas.contextTop,
      points = this.draft;
    this.canvas.clearContext(ctx);
    if (!points.length) return;
    const scale = this.scale();
    ctx.save();
    ctx.transform(...this.canvas.viewportTransform);
    ctx.strokeStyle = "#d4ff3f";
    ctx.lineWidth = 2 / scale;
    ctx.setLineDash([5 / scale, 4 / scale]);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, 6 / scale, 0, Math.PI * 2);
    ctx.fillStyle = "#111";
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

// Vector-only history avoids one native-resolution bitmap per edit. Background
// image is deliberately excluded and stays the untouched source for the session.
export class AnnotationHistory {
  private frames: object[][] = [[]];

  private restoring = false;

  private batching = false;

  private disposed = false;

  dispose() {
    this.disposed = true;
  }

  constructor(
    private canvas: Canvas,
    private changed: (canUndo: boolean) => void,
  ) {}

  capture() {
    if (this.restoring || this.batching) return;
    const frame = this.canvas.getObjects().map((object) => object.toObject(["selectable", "evented"]));
    if (JSON.stringify(frame) === JSON.stringify(this.frames[this.frames.length - 1])) return;
    this.frames.push(frame);
    if (this.frames.length > 65) this.frames.splice(0, 1);
    this.changed(this.frames.length > 1);
  }

  transaction(action: () => void) {
    this.batching = true;
    try {
      action();
    } finally {
      this.batching = false;
      this.capture();
    }
  }

  async undo() {
    if (this.disposed || this.restoring || this.frames.length < 2) return;
    this.restoring = true;
    try {
      // Enliven before touching the current canvas so a failure loses no edits.
      const objects = await util.enlivenObjects<FabricObject>(this.frames[this.frames.length - 2]);
      if (this.disposed) return;
      this.canvas.discardActiveObject();
      this.canvas.remove(...this.canvas.getObjects());
      this.canvas.add(...objects);
      this.frames.pop();
      this.canvas.requestRenderAll();
      this.changed(this.frames.length > 1);
    } finally {
      this.restoring = false;
    }
  }
}
