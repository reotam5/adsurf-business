import { mediaTime, mediaTimeToSeconds, roundMediaTime } from "../../wasm/index.js";
import { getElementLocalTime } from "../../animation/index.js";
import { resolveEffectParamsAtTime } from "../../animation/effect-param-channel.js";
import { buildGaussianBlurPasses, intensityToSigma } from "../../effects/definitions/blur.js";
import { effectsRegistry, resolveEffectPasses } from "../../effects/index.js";
import type { Effect, EffectPass } from "../../effects/types.js";
import { getSourceTimeAtClipTime } from "../../retime/index.js";
import { DEFAULT_GRAPHIC_SOURCE_SIZE, resolveGraphicElementParamsAtTime } from "../../graphics/index.js";
import {
  buildTextBackgroundFromElement,
  getTextMeasurementContext,
  measureTextElement,
} from "../../text/measure-element.js";
import { resolveColorAtTime, resolveOpacityAtTime } from "../../animation/values.js";
import { resolveTransformAtTime } from "../../rendering/animation-values.js";
import { videoCache } from "../video-cache/service.js";
import { applyTransitionBlend, resolveTransitionWindow, transitionBlendAt } from "../../transitions/index.js";
import { filtersRegistry } from "../../filters/registry.js";
import { registerDefaultFilters } from "../../filters/definitions/index.js";
import type { CanvasRenderer } from "./canvas-renderer.js";
import type { AnyBaseNode } from "./nodes/base-node.js";
import {
  BlurBackgroundNode,
  type BackdropSource,
  type ResolvedBlurBackgroundNodeState,
} from "./nodes/blur-background-node.js";
import { EffectLayerNode, type ResolvedEffectLayerNodeState } from "./nodes/effect-layer-node.js";
import { GraphicNode, type ResolvedGraphicNodeState } from "./nodes/graphic-node.js";
import { ImageNode, loadImageSource } from "./nodes/image-node.js";
import { StickerNode, loadStickerSource } from "./nodes/sticker-node.js";
import { TextNode, type ResolvedTextNodeState } from "./nodes/text-node.js";
import { VideoNode } from "./nodes/video-node.js";
import type { ResolvedVisualNodeState, ResolvedVisualSourceNodeState, VisualNodeParams } from "./nodes/visual-node.js";

type ResolveContext = {
  renderer: CanvasRenderer;
  time: number;
};

export async function resolveRenderTree({
  node,
  renderer,
  time,
}: {
  node: AnyBaseNode;
  renderer: CanvasRenderer;
  time: number;
}): Promise<void> {
  // Dispose consumers outside this frame before opening new decoders. Outgoing
  // transition tails remain active; blur sources keep their own clip window.
  const activeConsumers: Array<{ mediaId: string; consumerId?: string }> = [];
  function collectActive(current: AnyBaseNode): void {
    if (current instanceof VideoNode) {
      const window = resolveTransitionWindow({
        clipTime: mediaTime({ ticks: time - current.params.timeOffset }),
        duration: mediaTime({ ticks: current.params.duration }),
        transition: current.params.transition,
        transitionOut: current.params.transitionOut,
      });
      if (!window.expired)
        activeConsumers.push({ mediaId: current.params.mediaId, consumerId: current.params.cacheConsumerId });
    } else if (current instanceof BlurBackgroundNode && current.params.mediaType === "video") {
      const clipTime = time - current.params.timeOffset;
      if (clipTime >= 0 && clipTime < current.params.duration)
        activeConsumers.push({ mediaId: current.params.mediaId, consumerId: current.params.cacheConsumerId });
    }

    for (const child of current.children) collectActive(child);
  }

  collectActive(node);
  videoCache.retainConsumers(activeConsumers);
  await resolveNode({
    node,
    context: {
      renderer,
      time,
    },
  });
}

async function resolveNode({ node, context }: { node: AnyBaseNode; context: ResolveContext }): Promise<void> {
  if (node instanceof VideoNode) {
    node.resolved = await resolveVideoNode({ node, context });
  } else if (node instanceof ImageNode) {
    node.resolved = await resolveImageNode({ node, context });
  } else if (node instanceof StickerNode) {
    node.resolved = await resolveStickerNode({ node, context });
  } else if (node instanceof GraphicNode) {
    node.resolved = resolveGraphicNode({ node, context });
  } else if (node instanceof TextNode) {
    node.resolved = resolveTextNode({ node, context });
  } else if (node instanceof BlurBackgroundNode) {
    node.resolved = await resolveBlurBackgroundNode({ node, context });
  } else if (node instanceof EffectLayerNode) {
    node.resolved = resolveEffectLayerNode({ node, context });
  }

  await Promise.all(node.children.map((child) => resolveNode({ node: child, context })));
}

function resolveEffectPassGroups({
  effects,
  animations,
  localTime,
  width,
  height,
}: {
  effects: Effect[] | undefined;
  animations: VisualNodeParams["animations"];
  localTime: number;
  width: number;
  height: number;
}): EffectPass[][] {
  return (effects ?? [])
    .filter((effect) => effect.enabled)
    .map((effect) => {
      const resolvedParams = resolveEffectParamsAtTime({
        effectId: effect.id,
        params: effect.params,
        animations,
        localTime,
      });
      const definition = effectsRegistry.get(effect.type);
      return resolveEffectPasses({
        definition,
        effectParams: resolvedParams,
        width,
        height,
      });
    });
}

function resolveVisualState({
  params,
  context,
  sourceWidth,
  sourceHeight,
}: {
  params: VisualNodeParams;
  context: ResolveContext;
  sourceWidth: number;
  sourceHeight: number;
}): ResolvedVisualNodeState | null {
  const clipTime = context.time - params.timeOffset;
  const clipWindow = resolveTransitionWindow({
    clipTime: mediaTime({ ticks: clipTime }),
    duration: mediaTime({ ticks: params.duration }),
    transition: params.transition,
    transitionOut: params.transitionOut,
  });
  if (clipWindow.expired) {
    return null;
  }

  const localTime = getElementLocalTime({
    timelineTime: params.timeOffset + clipWindow.effectiveClipTime,
    elementStartTime: params.timeOffset,
    elementDuration: params.duration,
  });
  const transform = resolveTransformAtTime({
    baseTransform: params.transform,
    animations: params.animations,
    localTime,
  });
  const opacity = resolveOpacityAtTime({
    baseOpacity: params.opacity,
    animations: params.animations,
    localTime,
  });
  const containScale = Math.min(context.renderer.width / sourceWidth, context.renderer.height / sourceHeight);
  const effectWidth = Math.round(Math.abs(sourceWidth * containScale * transform.scaleX));
  const effectHeight = Math.round(Math.abs(sourceHeight * containScale * transform.scaleY));

  registerDefaultFilters();
  const cssFilters = (params.filters ?? [])
    .filter((filter) => filter.enabled && filtersRegistry.has(filter.type))
    .map((filter) => {
      const resolvedParams = resolveEffectParamsAtTime({
        effectId: filter.id,
        params: filter.params,
        animations: params.animations,
        localTime,
      });
      return filtersRegistry.get(filter.type).toCssFilter({ params: resolvedParams });
    })
    .filter((chain) => chain.length > 0);

  const state: ResolvedVisualNodeState = {
    localTime,
    transform,
    opacity,
    cssFilters,
    effectPasses: resolveEffectPassGroups({
      effects: params.effects,
      animations: params.animations,
      localTime,
      width: effectWidth,
      height: effectHeight,
    }),
  };

  const transition =
    clipWindow.blend?.role === "outgoing" ? (params.transitionOut ?? params.transition) : params.transition;
  if (clipWindow.blend && transition) {
    if (transition.type === "crossfade") {
      if (!transition.pairId) throw new Error("Crossfade pair identity is missing");
      return { ...state, dissolve: { pairId: transition.pairId, ...clipWindow.blend } };
    }

    return applyTransitionBlend({
      state,
      blend: transitionBlendAt({
        transition,
        role: clipWindow.blend.role,
        progress: clipWindow.blend.progress,
      }),
      canvasWidth: context.renderer.width,
      canvasHeight: context.renderer.height,
    });
  }

  return state;
}

async function resolveVideoNode({
  node,
  context,
}: {
  node: VideoNode;
  context: ResolveContext;
}): Promise<ResolvedVisualSourceNodeState | null> {
  const rawClipTime = context.time - node.params.timeOffset;
  const clipWindow = resolveTransitionWindow({
    clipTime: mediaTime({ ticks: rawClipTime }),
    duration: mediaTime({ ticks: node.params.duration }),
    transition: node.params.transition,
    transitionOut: node.params.transitionOut,
  });
  if (clipWindow.expired) {
    return null;
  }

  const clipTime = clipWindow.effectiveClipTime;

  const sourceTimeTicks =
    node.params.trimStart +
    getSourceTimeAtClipTime({
      clipTime,
      retime: node.params.retime,
    });
  const frame = await videoCache.getFrameAt({
    mediaId: node.params.mediaId,
    consumerId: node.params.cacheConsumerId,
    file: node.params.file,
    time: mediaTimeToSeconds({ time: roundMediaTime({ time: sourceTimeTicks }) }),
  });
  if (!frame) {
    return null;
  }

  const visualState = resolveVisualState({
    params: node.params,
    context,
    sourceWidth: frame.canvas.width,
    sourceHeight: frame.canvas.height,
  });
  if (!visualState) {
    return null;
  }

  return {
    ...visualState,
    source: frame.canvas,
    sourceWidth: frame.canvas.width,
    sourceHeight: frame.canvas.height,
  };
}

async function resolveImageNode({
  node,
  context,
}: {
  node: ImageNode;
  context: ResolveContext;
}): Promise<ResolvedVisualSourceNodeState | null> {
  const source = await loadImageSource({
    url: node.params.url,
    maxSourceSize: node.params.maxSourceSize,
  });
  const visualState = resolveVisualState({
    params: node.params,
    context,
    sourceWidth: source.width,
    sourceHeight: source.height,
  });
  if (!visualState) {
    return null;
  }

  return {
    ...visualState,
    source: source.source,
    sourceWidth: source.width,
    sourceHeight: source.height,
  };
}

async function resolveStickerNode({
  node,
  context,
}: {
  node: StickerNode;
  context: ResolveContext;
}): Promise<ResolvedVisualSourceNodeState | null> {
  const source = await loadStickerSource({ stickerId: node.params.stickerId });
  const sourceWidth = node.params.intrinsicWidth ?? source.width;
  const sourceHeight = node.params.intrinsicHeight ?? source.height;
  const visualState = resolveVisualState({
    params: node.params,
    context,
    sourceWidth,
    sourceHeight,
  });
  if (!visualState) {
    return null;
  }

  return {
    ...visualState,
    source: source.source,
    sourceWidth,
    sourceHeight,
  };
}

function resolveGraphicNode({
  node,
  context,
}: {
  node: GraphicNode;
  context: ResolveContext;
}): ResolvedGraphicNodeState | null {
  const visualState = resolveVisualState({
    params: node.params,
    context,
    sourceWidth: DEFAULT_GRAPHIC_SOURCE_SIZE,
    sourceHeight: DEFAULT_GRAPHIC_SOURCE_SIZE,
  });
  if (!visualState) {
    return null;
  }

  return {
    ...visualState,
    resolvedParams: resolveGraphicElementParamsAtTime({
      element: node.params,
      localTime: visualState.localTime,
    }),
  };
}

function resolveTextNode({ node, context }: { node: TextNode; context: ResolveContext }): ResolvedTextNodeState | null {
  const clipWindow = resolveTransitionWindow({
    clipTime: mediaTime({ ticks: context.time - node.params.startTime }),
    duration: mediaTime({ ticks: node.params.duration }),
    transitionOut: node.params.transitionOut,
  });
  if (clipWindow.expired) return null;
  const localTime = getElementLocalTime({
    timelineTime: node.params.startTime + clipWindow.effectiveClipTime,
    elementStartTime: node.params.startTime,
    elementDuration: node.params.duration,
  });
  const background = buildTextBackgroundFromElement({ element: node.params });

  const state: ResolvedTextNodeState = {
    transform: resolveTransformAtTime({
      baseTransform: node.params.transform,
      animations: node.params.animations,
      localTime,
    }),
    opacity: resolveOpacityAtTime({
      baseOpacity: node.params.opacity,
      animations: node.params.animations,
      localTime,
    }),
    textColor: resolveColorAtTime({
      baseColor: typeof node.params.params.color === "string" ? node.params.params.color : "#ffffff",
      animations: node.params.animations,
      propertyPath: "color",
      localTime,
    }),
    backgroundColor: resolveColorAtTime({
      baseColor: background.color,
      animations: node.params.animations,
      propertyPath: "background.color",
      localTime,
    }),
    effectPasses: resolveEffectPassGroups({
      effects: node.params.effects,
      animations: node.params.animations,
      localTime,
      width: context.renderer.width,
      height: context.renderer.height,
    }),
    measuredText: measureTextElement({
      element: node.params,
      canvasHeight: node.params.canvasHeight,
      localTime,
      ctx: getTextMeasurementContext(),
    }),
  };
  const transition = node.params.transitionOut;
  if (clipWindow.blend && transition) {
    if (transition.type === "crossfade") {
      if (!transition.pairId) throw Error("Crossfade pair identity is missing");
      return { ...state, dissolve: { pairId: transition.pairId, ...clipWindow.blend } };
    }

    return applyTransitionBlend({
      state,
      blend: transitionBlendAt({ transition, role: clipWindow.blend.role, progress: clipWindow.blend.progress }),
      canvasWidth: context.renderer.width,
      canvasHeight: context.renderer.height,
    });
  }

  return state;
}

async function resolveBlurBackgroundNode({
  node,
  context,
}: {
  node: BlurBackgroundNode;
  context: ResolveContext;
}): Promise<ResolvedBlurBackgroundNodeState | null> {
  const clipTime = context.time - node.params.timeOffset;
  if (clipTime < 0 || clipTime >= node.params.duration) {
    return null;
  }

  const backdropSource = await resolveBackdropSource({ node, clipTime });
  if (!backdropSource) {
    return null;
  }

  return {
    backdropSource,
    passes: buildGaussianBlurPasses({
      sigmaX: intensityToSigma({
        intensity: node.params.blurIntensity,
        resolution: context.renderer.width,
        reference: 1920,
      }),
      sigmaY: intensityToSigma({
        intensity: node.params.blurIntensity,
        resolution: context.renderer.height,
        reference: 1080,
      }),
    }),
  };
}

async function resolveBackdropSource({
  node,
  clipTime,
}: {
  node: BlurBackgroundNode;
  clipTime: number;
}): Promise<BackdropSource | null> {
  if (node.params.mediaType === "video") {
    const sourceTimeTicks =
      node.params.trimStart +
      getSourceTimeAtClipTime({
        clipTime,
        retime: node.params.retime,
      });
    const frame = await videoCache.getFrameAt({
      mediaId: node.params.mediaId,
      consumerId: node.params.cacheConsumerId,
      file: node.params.file,
      time: mediaTimeToSeconds({ time: roundMediaTime({ time: sourceTimeTicks }) }),
    });
    if (!frame) {
      return null;
    }

    return {
      source: frame.canvas,
      width: frame.canvas.width,
      height: frame.canvas.height,
    };
  }

  const source = await loadImageSource({ url: node.params.url });
  return {
    source: source.source,
    width: source.width,
    height: source.height,
  };
}

function resolveEffectLayerNode({
  node,
  context,
}: {
  node: EffectLayerNode;
  context: ResolveContext;
}): ResolvedEffectLayerNodeState | null {
  const time = context.time;
  if (time < node.params.timeOffset - 1e-6 || time >= node.params.timeOffset + node.params.duration + 1e-6) {
    return null;
  }

  const definition = effectsRegistry.get(node.params.effectType);
  const passes = resolveEffectPasses({
    definition,
    effectParams: node.params.effectParams,
    width: context.renderer.width,
    height: context.renderer.height,
  });
  if (passes.length === 0) {
    return null;
  }

  return {
    passes,
  };
}
