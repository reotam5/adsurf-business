export {
  getChannelValueAtTime,
  getDiscreteChannelValueAtTime,
  getScalarChannelValueAtTime,
  getScalarSegmentInterpolation,
  normalizeChannel,
} from "./interpolation.js";

export {
  clampAnimationsToDuration,
  cloneAnimations,
  getChannel,
  removeElementKeyframe,
  retimeElementKeyframe,
  setBindingComponentChannel,
  setChannel,
  splitAnimationsAtTime,
  updateScalarKeyframeCurve,
  upsertPathKeyframe,
} from "./keyframes.js";

export { getElementLocalTime, resolveAnimationPathValueAtTime } from "./resolve.js";

export { getElementKeyframes, getKeyframeById, getKeyframeAtTime, hasKeyframesForPath } from "./keyframe-query.js";

export {
  type EditableScalarChannels,
  getEditableScalarChannel,
  getEditableScalarChannels,
  getScalarKeyframeContext,
} from "./graph-channels.js";

export { getCurveHandlesForNormalizedCubicBezier, getNormalizedCubicBezierForScalarSegment } from "./curve-bridge.js";

export {
  buildGraphicParamPath,
  isGraphicParamPath,
  parseGraphicParamPath,
  resolveGraphicParamsAtTime,
} from "./graphic-param-channel.js";

export {
  buildEffectParamPath,
  isEffectParamPath,
  parseEffectParamPath,
  removeEffectParamKeyframe,
  resolveEffectParamsAtTime,
} from "./effect-param-channel.js";

export { getGroupKeyframesAtTime, hasGroupKeyframeAtTime, type GroupKeyframeRef } from "./property-groups.js";

export { isAnimationPath, isAnimationPropertyPath } from "./path.js";

export type { NumericSpec } from "./types.js";
