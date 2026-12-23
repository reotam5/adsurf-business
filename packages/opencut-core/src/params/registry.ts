import type { ParamDefinition, ParamValue, ParamValues } from "./index.js";
import { MIN_TRANSFORM_SCALE } from "../animation/transform.js";
import type { BlendMode } from "../rendering/index.js";
import type { ElementType, TimelineElement } from "../timeline/index.js";
import { DEFAULTS } from "../timeline/defaults.js";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "../timeline/audio-constants.js";
import { CORNER_RADIUS_MAX, CORNER_RADIUS_MIN } from "../text/background.js";

export type ElementParamDefinition<TKey extends string = string> = ParamDefinition<TKey> & {
  read?: ({ element }: { element: TimelineElement }) => ParamValue | null;
  write?: ({ element, value }: { element: TimelineElement; value: ParamValue }) => TimelineElement;
};

export function buildDefaultParamValues(params: readonly ParamDefinition[]): ParamValues {
  const values: ParamValues = {};
  for (const param of params) {
    values[param.key] = param.default;
  }

  return values;
}

export class DefinitionRegistry<TKey extends string, TDefinition> {
  private definitions = new Map<TKey, TDefinition>();

  private entityName: string;

  constructor(entityName: string) {
    this.entityName = entityName;
  }

  register({ key, definition }: { key: TKey; definition: TDefinition }): void {
    this.definitions.set(key, definition);
  }

  has(key: TKey): boolean {
    return this.definitions.has(key);
  }

  get(key: TKey): TDefinition {
    const def = this.definitions.get(key);
    if (!def) {
      throw new Error(`Unknown ${this.entityName}: ${key}`);
    }

    return def;
  }

  getAll(): TDefinition[] {
    return Array.from(this.definitions.values());
  }
}

const BLEND_MODE_OPTIONS: Array<{ value: BlendMode; label: string }> = [
  { value: "normal", label: "ノーマル" },
  { value: "darken", label: "暗く" },
  { value: "multiply", label: "乗算" },
  { value: "color-burn", label: "焼き込みカラー" },
  { value: "lighten", label: "明るく" },
  { value: "screen", label: "スクリーン" },
  { value: "plus-lighter", label: "加算" },
  { value: "color-dodge", label: "覆い焼きカラー" },
  { value: "overlay", label: "オーバーレイ" },
  { value: "soft-light", label: "ソフトライト" },
  { value: "hard-light", label: "ハードライト" },
  { value: "difference", label: "差の絶対値" },
  { value: "exclusion", label: "除外" },
  { value: "hue", label: "色相" },
  { value: "saturation", label: "彩度" },
  { value: "color", label: "カラー" },
  { value: "luminosity", label: "輝度" },
];

const visualElementParams: ElementParamDefinition[] = [
  {
    key: "transform.positionX",
    label: "位置 X",
    type: "number",
    default: DEFAULTS.element.transform.position.x,
    min: -100_000,
    step: 1,
  },
  {
    key: "transform.positionY",
    label: "位置 Y",
    type: "number",
    default: DEFAULTS.element.transform.position.y,
    min: -100_000,
    step: 1,
  },
  {
    key: "transform.scaleX",
    label: "スケール X",
    type: "number",
    default: DEFAULTS.element.transform.scaleX,
    min: MIN_TRANSFORM_SCALE,
    step: 0.01,
  },
  {
    key: "transform.scaleY",
    label: "スケール Y",
    type: "number",
    default: DEFAULTS.element.transform.scaleY,
    min: MIN_TRANSFORM_SCALE,
    step: 0.01,
  },
  {
    key: "transform.rotate",
    label: "回転",
    type: "number",
    default: DEFAULTS.element.transform.rotate,
    min: -360,
    max: 360,
    step: 1,
  },
  {
    key: "opacity",
    label: "不透明度",
    type: "number",
    default: DEFAULTS.element.opacity,
    min: 0,
    max: 1,
    step: 0.01,
  },
  {
    key: "blendMode",
    label: "ブレンドモード",
    type: "select",
    default: DEFAULTS.element.blendMode,
    keyframable: false,
    options: BLEND_MODE_OPTIONS,
  },
];

const audioElementParams: ElementParamDefinition[] = [
  {
    key: "volume",
    label: "音量 (dB)",
    type: "number",
    default: DEFAULTS.element.volume,
    min: VOLUME_DB_MIN,
    max: VOLUME_DB_MAX,
    step: 0.01,
  },
  {
    key: "muted",
    label: "ミュート",
    type: "boolean",
    default: false,
    keyframable: false,
  },
];

const textElementParams: ElementParamDefinition[] = [
  {
    key: "content",
    label: "コンテンツ",
    type: "text",
    default: "Default text",
    keyframable: false,
  },
  {
    key: "fontFamily",
    label: "フォント",
    type: "font",
    default: "Arial",
    keyframable: false,
  },
  {
    key: "fontSize",
    label: "フォントサイズ",
    type: "number",
    default: 15,
    min: 1,
    step: 1,
  },
  {
    key: "color",
    label: "色",
    type: "color",
    default: "#ffffff",
  },
  {
    key: "textAlign",
    label: "テキスト揃え",
    type: "select",
    default: "center",
    keyframable: false,
    options: [
      { value: "left", label: "左揃え" },
      { value: "center", label: "中央揃え" },
      { value: "right", label: "右揃え" },
    ],
  },
  {
    key: "fontWeight",
    label: "フォントの太さ",
    type: "select",
    default: "normal",
    keyframable: false,
    options: [
      { value: "normal", label: "ノーマル" },
      { value: "bold", label: "太字" },
    ],
  },
  {
    key: "fontStyle",
    label: "フォントスタイル",
    type: "select",
    default: "normal",
    keyframable: false,
    options: [
      { value: "normal", label: "ノーマル" },
      { value: "italic", label: "イタリック" },
    ],
  },
  {
    key: "textDecoration",
    label: "文字装飾",
    type: "select",
    default: "none",
    keyframable: false,
    options: [
      { value: "none", label: "なし" },
      { value: "underline", label: "下線" },
      { value: "line-through", label: "取り消し線" },
    ],
  },
  {
    key: "letterSpacing",
    label: "文字間隔",
    type: "number",
    default: DEFAULTS.text.letterSpacing,
    min: -100,
    step: 0.1,
  },
  {
    key: "lineHeight",
    label: "行の高さ",
    type: "number",
    default: DEFAULTS.text.lineHeight,
    min: 0.1,
    step: 0.1,
  },
  {
    key: "background.enabled",
    label: "背景を有効化",
    type: "boolean",
    default: DEFAULTS.text.background.enabled,
    keyframable: false,
  },
  {
    key: "background.color",
    label: "背景色",
    type: "color",
    default: DEFAULTS.text.background.color,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
  {
    key: "background.cornerRadius",
    label: "背景の角丸",
    type: "number",
    default: DEFAULTS.text.background.cornerRadius,
    min: CORNER_RADIUS_MIN,
    max: CORNER_RADIUS_MAX,
    step: 1,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
  {
    key: "background.paddingX",
    label: "背景の左右余白",
    type: "number",
    default: DEFAULTS.text.background.paddingX,
    min: 0,
    step: 1,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
  {
    key: "background.paddingY",
    label: "背景の上下余白",
    type: "number",
    default: DEFAULTS.text.background.paddingY,
    min: 0,
    step: 1,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
  {
    key: "background.offsetX",
    label: "背景オフセット X",
    type: "number",
    default: DEFAULTS.text.background.offsetX,
    min: -100_000,
    step: 1,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
  {
    key: "background.offsetY",
    label: "背景オフセット Y",
    type: "number",
    default: DEFAULTS.text.background.offsetY,
    min: -100_000,
    step: 1,
    dependencies: [{ param: "background.enabled", equals: true }],
  },
];

export const elementParamRegistry = new DefinitionRegistry<ElementType, readonly ElementParamDefinition[]>(
  "element params",
);

elementParamRegistry.register({
  key: "video",
  definition: [...visualElementParams, ...audioElementParams],
});

elementParamRegistry.register({ key: "image", definition: visualElementParams });

elementParamRegistry.register({
  key: "text",
  definition: [...textElementParams, ...visualElementParams],
});

elementParamRegistry.register({
  key: "sticker",
  definition: visualElementParams,
});

elementParamRegistry.register({
  key: "graphic",
  definition: visualElementParams,
});

elementParamRegistry.register({ key: "audio", definition: audioElementParams });

elementParamRegistry.register({ key: "effect", definition: [] });

export function getElementParams({ element }: { element: TimelineElement }): readonly ElementParamDefinition[] {
  return elementParamRegistry.has(element.type) ? elementParamRegistry.get(element.type) : [];
}

export function getBuiltInElementParams({ type }: { type: ElementType }): readonly ElementParamDefinition[] {
  return elementParamRegistry.has(type) ? elementParamRegistry.get(type) : [];
}

export function getElementParam({
  element,
  key,
}: {
  element: TimelineElement;
  key: string;
}): ElementParamDefinition | null {
  return getElementParams({ element }).find((param) => param.key === key) ?? null;
}

export function readElementParamValue({
  element,
  param,
}: {
  element: TimelineElement;
  param: ElementParamDefinition;
}): ParamValue | null {
  if (param.read) {
    return param.read({ element });
  }

  if ("params" in element) {
    return element.params[param.key] ?? param.default;
  }

  return null;
}

export function writeElementParamValue({
  element,
  param,
  value,
}: {
  element: TimelineElement;
  param: ElementParamDefinition;
  value: ParamValue;
}): TimelineElement {
  if (param.write) {
    return param.write({ element, value });
  }

  if ("params" in element) {
    return {
      ...element,
      params: {
        ...element.params,
        [param.key]: value,
      },
    };
  }

  return element;
}

export function buildElementParamValues({ element }: { element: TimelineElement }): ParamValues {
  const values: ParamValues = {};
  for (const param of getElementParams({ element })) {
    const value = readElementParamValue({ element, param });
    if (value !== null) {
      values[param.key] = value;
    }
  }

  return values;
}
