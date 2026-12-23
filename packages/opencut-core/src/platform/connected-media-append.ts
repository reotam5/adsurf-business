// Pure plan for the entity's existing canonical media/clip ops. The caller
// posts the WHOLE list at expectedVersion. A conflict must reload/replan;
// neither history nor a clip is committed on its own.
import { buildVedClipElement } from "./clip-element.js";
import { mediaTime, TICKS_PER_SECOND } from "./time-core.js";

export type ConnectedAppendSource = {
  assetId: string;
  mediaId?: string;
  kind: "video" | "image" | "audio";
  name: string;
  duration?: number;
};

type Track = { id: string; type: string; elements: Array<{ mediaId?: string; startTime: number; duration: number }> };

type Document = {
  autoAppendedAssetIds?: string[];
  mediaAssets?: Array<{ id: string; assetId: string }>;
  scenes?: Array<{ isMain?: boolean; tracks: { main: Track; overlay: Track[]; audio?: Track[] } }>;
};

export function buildConnectedAppendOps(document: unknown, sources: ConnectedAppendSource[]) {
  const doc = document as Document;
  const scene = doc.scenes?.find((s) => s.isMain) ?? doc.scenes?.[0];
  if (!scene) throw new Error("Connected media append requires a main scene");
  const tracks = [scene.tracks.main, ...scene.tracks.overlay, ...(scene.tracks.audio ?? [])];
  const consumed = new Set(doc.autoAppendedAssetIds ?? []);
  const bindings = doc.mediaAssets ?? [];
  const existingMediaIds = new Set(tracks.flatMap((track) => track.elements.map((e) => e.mediaId).filter(Boolean)));
  let end = Math.max(0, ...tracks.flatMap((track) => track.elements.map((e) => e.startTime + e.duration)));
  let audioTrackId = scene.tracks.audio?.[0]?.id;
  const ops: Array<{ op: string } & Record<string, unknown>> = [];
  for (const source of sources) {
    if (consumed.has(source.assetId)) continue;
    consumed.add(source.assetId);
    const binding = bindings.find((b) => b.assetId === source.assetId);
    const mediaId = binding?.id ?? source.mediaId ?? `ved-${source.assetId}`;
    // Also migrate manually-added/legacy clips without inserting again.
    const alreadyOnTimeline = existingMediaIds.has(mediaId);
    const seconds = source.kind === "image" ? 5 : source.duration;
    if (!alreadyOnTimeline && (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0)) {
      throw new Error(`Connected media duration is unavailable: ${source.name}`);
    }

    ops.push({
      op: "media.add_asset",
      assetId: source.assetId,
      id: mediaId,
      kind: source.kind,
      name: source.name,
      autoAppend: true,
    });
    if (alreadyOnTimeline) continue;
    let trackId = scene.tracks.main.id;
    if (source.kind === "audio") {
      if (!audioTrackId) {
        audioTrackId = `ved-auto-audio-${scene.tracks.main.id}`;
        ops.push({ op: "track.add", type: "audio", id: audioTrackId, name: "Audio" });
      }

      trackId = audioTrackId;
    }

    const duration = Math.max(1, Math.round(seconds! * TICKS_PER_SECOND));
    ops.push({
      op: "clip.insert",
      trackId,
      element: {
        ...buildVedClipElement({
          kind: source.kind,
          mediaId,
          name: source.name,
          startTime: mediaTime({ ticks: end }),
          duration: mediaTime({ ticks: duration }),
        }),
        id: `ved-auto-${source.assetId}`,
      },
    });
    end += duration;
    existingMediaIds.add(mediaId);
  }

  return ops;
}
