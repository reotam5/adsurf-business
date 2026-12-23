import type { SceneTracks, TimelineTrack } from "../../timeline/index.js";
import type { MediaAsset } from "../../media/types.js";
import { RootNode } from "./nodes/root-node.js";
import { VideoNode } from "./nodes/video-node.js";
import { ImageNode } from "./nodes/image-node.js";
import { TextNode } from "./nodes/text-node.js";
import { StickerNode } from "./nodes/sticker-node.js";
import { GraphicNode } from "./nodes/graphic-node.js";
import { ColorNode } from "./nodes/color-node.js";
import { BlurBackgroundNode } from "./nodes/blur-background-node.js";
import { EffectLayerNode } from "./nodes/effect-layer-node.js";
import type { AnyBaseNode } from "./nodes/base-node.js";
import type { TBackground, TCanvasSize } from "../../project/types.js";
import { DEFAULT_BACKGROUND_BLUR_INTENSITY } from "../../background/blur.js";
import { buildTransformFromParams, readBlendModeFromParams, readOpacityFromParams } from "../../rendering/index.js";

import {
  findTransitionPredecessor,
  unavailableTransitionMediaType,
  TransitionMediaUnavailableError,
} from "../../transitions/index.js";

const PREVIEW_MAX_IMAGE_SIZE = 2048;

function getVisibleSortedElements({ track }: { track: TimelineTrack }) {
  return track.elements
    .filter((element) => !("hidden" in element && element.hidden))
    .slice()
    .sort((a, b) => {
      if (a.startTime !== b.startTime) return a.startTime - b.startTime;
      return a.id.localeCompare(b.id);
    });
}

function buildTrackNodes({
  tracks,
  mediaMap,
  canvasSize,
  isPreview,
}: {
  tracks: TimelineTrack[];
  mediaMap: Map<string, MediaAsset>;
  canvasSize: TCanvasSize;
  isPreview?: boolean;
}): AnyBaseNode[] {
  const nodes: AnyBaseNode[] = [];

  for (const track of tracks) {
    const elements = getVisibleSortedElements({ track });

    const emittedNodes = new Map<string, AnyBaseNode>();
    const visualPairs: Array<{
      element: (typeof elements)[number];
      node: AnyBaseNode;
    }> = [];

    for (const element of elements) {
      const firstNodeIndex = nodes.length;
      if (element.type === "effect") {
        nodes.push(
          new EffectLayerNode({
            effectType: element.effectType,
            effectParams: element.params,
            timeOffset: element.startTime,
            duration: element.duration,
          }),
        );
        emittedNodes.set(element.id, nodes[nodes.length - 1]);
        continue;
      }

      if (element.type === "video" || element.type === "image") {
        const mediaAsset = mediaMap.get(element.mediaId);
        if (!mediaAsset?.file || !mediaAsset?.url) {
          continue;
        }

        if (element.type === "video" && mediaAsset.type === "video") {
          const videoNode = new VideoNode({
            mediaId: mediaAsset.id,
            cacheConsumerId: JSON.stringify(["visual", element.id]),
            url: mediaAsset.url,
            file: mediaAsset.file,
            duration: element.duration,
            timeOffset: element.startTime,
            trimStart: element.trimStart,
            trimEnd: element.trimEnd,
            retime: element.retime,
            transform: buildTransformFromParams({ params: element.params }),
            animations: element.animations,
            opacity: readOpacityFromParams({ params: element.params }),
            blendMode: readBlendModeFromParams({ params: element.params }),
            effects: element.effects ?? [],
            filters: element.filters ?? [],
            masks: element.masks ?? [],
          });
          nodes.push(videoNode);
          visualPairs.push({ element, node: videoNode });
        }

        if (element.type === "image" && mediaAsset.type === "image") {
          const imageNode = new ImageNode({
            url: mediaAsset.url,
            duration: element.duration,
            timeOffset: element.startTime,
            trimStart: element.trimStart,
            trimEnd: element.trimEnd,
            transform: buildTransformFromParams({ params: element.params }),
            animations: element.animations,
            opacity: readOpacityFromParams({ params: element.params }),
            blendMode: readBlendModeFromParams({ params: element.params }),
            effects: element.effects ?? [],
            filters: element.filters ?? [],
            masks: element.masks ?? [],
            ...(isPreview && {
              maxSourceSize: PREVIEW_MAX_IMAGE_SIZE,
            }),
          });
          nodes.push(imageNode);
          visualPairs.push({ element, node: imageNode });
        }
      }

      if (element.type === "text") {
        nodes.push(
          new TextNode({
            ...element,
            transform: buildTransformFromParams({ params: element.params }),
            opacity: readOpacityFromParams({ params: element.params }),
            blendMode: readBlendModeFromParams({ params: element.params }),
            canvasCenter: { x: canvasSize.width / 2, y: canvasSize.height / 2 },
            canvasHeight: canvasSize.height,
            textBaseline: "middle",
            effects: element.effects ?? [],
          }),
        );
      }

      if (element.type === "sticker") {
        nodes.push(
          new StickerNode({
            stickerId: element.stickerId,
            intrinsicWidth: element.intrinsicWidth,
            intrinsicHeight: element.intrinsicHeight,
            duration: element.duration,
            timeOffset: element.startTime,
            trimStart: element.trimStart,
            trimEnd: element.trimEnd,
            transform: buildTransformFromParams({ params: element.params }),
            animations: element.animations,
            opacity: readOpacityFromParams({ params: element.params }),
            blendMode: readBlendModeFromParams({ params: element.params }),
            effects: element.effects ?? [],
          }),
        );
      }

      if (element.type === "graphic") {
        nodes.push(
          new GraphicNode({
            definitionId: element.definitionId,
            params: element.params,
            duration: element.duration,
            timeOffset: element.startTime,
            trimStart: element.trimStart,
            trimEnd: element.trimEnd,
            transform: buildTransformFromParams({ params: element.params }),
            animations: element.animations,
            opacity: readOpacityFromParams({ params: element.params }),
            blendMode: readBlendModeFromParams({ params: element.params }),
            effects: element.effects ?? [],
            masks: element.masks ?? [],
          }),
        );
      }

      if (nodes.length > firstNodeIndex) emittedNodes.set(element.id, nodes[firstNodeIndex]);
    }

    // Transition pairing: an element with transitionIn whose predecessor
    // ends exactly at its start renders the transition window; the
    // predecessor holds its final frame (handle-less model).
    for (const { element, node } of visualPairs) {
      const transitionIn = (element as { transitionIn?: import("../../transitions/types.js").TransitionInstance })
        .transitionIn;
      if (!transitionIn) continue;
      const prev = findTransitionPredecessor({ elements, elementId: element.id });
      if (!prev) continue;
      const predecessorNode = emittedNodes.get(prev.id);
      if (!predecessorNode) continue;
      const ref = {
        pairId: JSON.stringify([track.id, element.id]),
        type: transitionIn.type,
        duration: transitionIn.duration,
        params: transitionIn.params,
      };
      (node.params as { transition?: object }).transition = { role: "incoming", ...ref };
      (predecessorNode.params as { transitionOut?: object }).transitionOut = { role: "outgoing", ...ref };
    }
  }

  return nodes;
}

function buildBlurBackgroundNodes({
  track,
  mediaMap,
  blurIntensity,
}: {
  track: TimelineTrack | undefined;
  mediaMap: Map<string, MediaAsset>;
  blurIntensity: number;
}): AnyBaseNode[] {
  if (!track) {
    return [];
  }

  const nodes: AnyBaseNode[] = [];
  const elements = getVisibleSortedElements({ track });

  for (const element of elements) {
    if (element.type !== "video" && element.type !== "image") {
      continue;
    }

    const mediaAsset = mediaMap.get(element.mediaId);
    if (!mediaAsset?.file || !mediaAsset?.url || (mediaAsset.type !== "video" && mediaAsset.type !== "image")) {
      continue;
    }

    nodes.push(
      new BlurBackgroundNode({
        mediaId: mediaAsset.id,
        cacheConsumerId: JSON.stringify(["blur-background", element.id]),
        url: mediaAsset.url,
        file: mediaAsset.file,
        mediaType: mediaAsset.type,
        duration: element.duration,
        timeOffset: element.startTime,
        trimStart: element.trimStart,
        trimEnd: element.trimEnd,
        retime: element.type === "video" ? element.retime : undefined,
        blurIntensity,
      }),
    );
  }

  return nodes;
}

/** Shared readiness check for nonpreview renders, including snapshots that
 * otherwise reuse the editable preview tree. Does not modify document state. */
export function assertTransitionMediaAvailable(tracks: SceneTracks, mediaAssets: MediaAsset[]): void {
  const visible = [...tracks.overlay, tracks.main].filter((t) => !("hidden" in t && t.hidden));
  for (const track of visible) {
    const elements = getVisibleSortedElements({ track });
    for (const element of elements) {
      if (!("transitionIn" in element) || !element.transitionIn) continue;
      const previous = findTransitionPredecessor({ elements, elementId: element.id });
      if (!previous) continue;
      const type = unavailableTransitionMediaType([previous, element], mediaAssets);
      if (type) throw new TransitionMediaUnavailableError(track.id, element.id, type);
    }
  }
}

export type BuildSceneParams = {
  canvasSize: TCanvasSize;
  tracks: SceneTracks;
  mediaAssets: MediaAsset[];
  duration: number;
  background: TBackground;
  isPreview?: boolean;
};

export function buildScene({ canvasSize, tracks, mediaAssets, duration, background, isPreview }: BuildSceneParams) {
  if (!isPreview) assertTransitionMediaAvailable(tracks, mediaAssets);
  const rootNode = new RootNode({ duration });
  const mediaMap = new Map(mediaAssets.map((m) => [m.id, m]));

  const visibleTracks = [
    ...tracks.overlay.filter((track) => !("hidden" in track && track.hidden)),
    ...(!tracks.main.hidden ? [tracks.main] : []),
  ];
  const orderedTracksBottomToTop = visibleTracks.slice().reverse();
  const mainTrack = tracks.main.hidden ? undefined : tracks.main;

  const allNodes = buildTrackNodes({
    tracks: orderedTracksBottomToTop,
    mediaMap,
    canvasSize,
    isPreview,
  });

  if (background.type === "blur") {
    const blurNodes = buildBlurBackgroundNodes({
      track: mainTrack,
      mediaMap,
      blurIntensity: background.blurIntensity ?? DEFAULT_BACKGROUND_BLUR_INTENSITY,
    });
    for (const node of blurNodes) {
      rootNode.add(node);
    }
  } else if (background.type === "color" && background.color !== "transparent") {
    rootNode.add(new ColorNode({ color: background.color }));
  }

  for (const node of allNodes) {
    rootNode.add(node);
  }

  return rootNode;
}
