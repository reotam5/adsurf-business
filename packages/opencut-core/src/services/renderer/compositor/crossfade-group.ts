import type { FrameItemDescriptor } from "./types.js";

export type CrossfadeGroup = {
  end: number;
  progress: number;
  outgoing: FrameItemDescriptor[];
  incoming: FrameItemDescriptor[];
};

// Source and mask-stroke layers form one endpoint. Unrelated layers between
// endpoints remain at their original z position in both complete composites.
export function collectCrossfadeGroup(items: FrameItemDescriptor[], start: number): CrossfadeGroup | null {
  const first = items[start];
  if (first?.type !== "layer" || !first.dissolve) return null;
  const { pairId, progress } = first.dissolve;
  let end = start;
  for (let i = start + 1; i < items.length; i++) {
    const item = items[i];
    if (item.type === "layer" && item.dissolve?.pairId === pairId) end = i;
  }

  const outgoing: FrameItemDescriptor[] = [],
    incoming: FrameItemDescriptor[] = [];
  for (let i = start; i <= end; i++) {
    const item = items[i];
    if (item.type !== "layer" || !item.dissolve) {
      outgoing.push(item);
      incoming.push(item);
      continue;
    }

    if (item.dissolve.pairId !== pairId) throw Error("Overlapping crossfade group spans");
    if (Math.abs(item.dissolve.progress - progress) > 1e-9) throw Error("Crossfade progress mismatch");
    const { dissolve, ...layer } = item;
    (dissolve.role === "outgoing" ? outgoing : incoming).push(layer);
  }

  return { end, progress: Math.min(1, Math.max(0, progress)), outgoing, incoming };
}
