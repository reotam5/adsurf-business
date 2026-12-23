import { ClipTransitionTab } from "../../../../transitions/components/transition-tab.js";
import { ClipFiltersTab } from "../../../../filters/components/filters-tab.js";
import type { ReactNode } from "react";
import type {
  EffectElement,
  GraphicElement,
  ImageElement,
  MaskableElement,
  RetimableElement,
  StickerElement,
  TextElement,
  VisualElement,
  VideoElement,
  AudioElement,
  TimelineElement,
} from "../../../../timeline/index.js";
import type { MediaAsset } from "../../../../media/types.js";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  TextFontIcon,
  ArrowExpandIcon,
  RainDropIcon,
  MusicNote03Icon,
  MagicWand05Icon,
  DashboardSpeed02Icon,
  ArrowRightDoubleIcon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { ElementParamsTab } from "./components/element-params-tab.js";
import { ClipEffectsTab, StandaloneEffectTab } from "../../../../effects/components/effects-tab.js";
import { MasksTab } from "../../../../masks/components/masks-tab.js";
import { SpeedTab } from "../../../../speed/components/speed-tab.js";
import { GraphicTab } from "../../../../graphics/components/graphic-tab.js";
import { OcShapesIcon } from "../../../icons/index.js";

const TRANSFORM_PARAM_KEYS = [
  "transform.positionX",
  "transform.positionY",
  "transform.scaleX",
  "transform.scaleY",
  "transform.rotate",
] as const;

const BLENDING_PARAM_KEYS = ["opacity", "blendMode"] as const;
const AUDIO_PARAM_KEYS = ["volume", "muted"] as const;

const TEXT_PARAM_KEYS = [
  "content",
  "fontFamily",
  "fontSize",
  "color",
  "textAlign",
  "fontWeight",
  "fontStyle",
  "textDecoration",
  "letterSpacing",
  "lineHeight",
  "background.enabled",
  "background.color",
  "background.cornerRadius",
  "background.paddingX",
  "background.paddingY",
  "background.offsetX",
  "background.offsetY",
] as const;

export type TabContentProps = {
  trackId: string;
};

export type PropertiesTabDef = {
  id: string;
  label: string;
  icon: ReactNode;
  content: (props: TabContentProps) => ReactNode;
};

export type ElementPropertiesConfig = {
  defaultTab: string;
  tabs: PropertiesTabDef[];
};

function buildTransformTab({ element }: { element: VisualElement }): PropertiesTabDef {
  return {
    id: "transform",
    label: "トランスフォーム",
    icon: <HugeiconsIcon icon={ArrowExpandIcon} size={16} />,
    content: ({ trackId }) => (
      <ElementParamsTab element={element} trackId={trackId} paramKeys={TRANSFORM_PARAM_KEYS} sectionKey="transform" />
    ),
  };
}

function buildBlendingTab({ element }: { element: VisualElement }): PropertiesTabDef {
  return {
    id: "blending",
    label: "ブレンド",
    icon: <HugeiconsIcon icon={RainDropIcon} size={16} />,
    content: ({ trackId }) => (
      <ElementParamsTab element={element} trackId={trackId} paramKeys={BLENDING_PARAM_KEYS} sectionKey="blending" />
    ),
  };
}

function buildAudioTab({ element }: { element: AudioElement | VideoElement }): PropertiesTabDef {
  return {
    id: "audio",
    label: "オーディオ",
    icon: <HugeiconsIcon icon={MusicNote03Icon} size={16} />,
    content: ({ trackId }) => (
      <ElementParamsTab element={element} trackId={trackId} paramKeys={AUDIO_PARAM_KEYS} sectionKey="audio" />
    ),
  };
}

function buildSpeedTab({ element }: { element: RetimableElement }): PropertiesTabDef {
  return {
    id: "speed",
    label: "速度",
    icon: <HugeiconsIcon icon={DashboardSpeed02Icon} size={16} />,
    content: ({ trackId }) => <SpeedTab element={element} trackId={trackId} />,
  };
}

function buildMasksTab({ element }: { element: MaskableElement }): PropertiesTabDef {
  return {
    id: "masks",
    label: "マスク",
    icon: <OcShapesIcon size={16} />,
    content: ({ trackId }) => <MasksTab element={element} trackId={trackId} />,
  };
}

function buildClipEffectsTab({ element }: { element: VisualElement }): PropertiesTabDef {
  return {
    id: "effects",
    label: "エフェクト",
    icon: <HugeiconsIcon icon={MagicWand05Icon} size={16} />,
    content: ({ trackId }) => <ClipEffectsTab element={element} trackId={trackId} />,
  };
}

function buildClipTransitionTab({ element }: { element: VideoElement | ImageElement }): PropertiesTabDef {
  return {
    id: "transition",
    label: "トランジション",
    icon: <HugeiconsIcon icon={ArrowRightDoubleIcon} size={16} />,
    content: ({ trackId }) => <ClipTransitionTab element={element} trackId={trackId} />,
  };
}

function buildClipFiltersTab({ element }: { element: VideoElement | ImageElement }): PropertiesTabDef {
  return {
    id: "adjustments",
    label: "調整",
    icon: <HugeiconsIcon icon={SlidersHorizontalIcon} size={16} />,
    content: ({ trackId }) => <ClipFiltersTab element={element} trackId={trackId} />,
  };
}

function buildTextTab({ element }: { element: TextElement }): PropertiesTabDef {
  return {
    id: "text",
    label: "テキスト",
    icon: <HugeiconsIcon icon={TextFontIcon} size={16} />,
    content: ({ trackId }) => (
      <ElementParamsTab element={element} trackId={trackId} paramKeys={TEXT_PARAM_KEYS} sectionKey="text" />
    ),
  };
}

function buildGraphicTab({ element }: { element: GraphicElement }): PropertiesTabDef {
  return {
    id: "graphic",
    label: "グラフィック",
    icon: <OcShapesIcon size={16} />,
    content: ({ trackId }) => <GraphicTab element={element} trackId={trackId} />,
  };
}

function buildStandaloneEffectTab({ element }: { element: EffectElement }): PropertiesTabDef {
  return {
    id: "effects",
    label: "エフェクト",
    icon: <HugeiconsIcon icon={MagicWand05Icon} size={16} />,
    content: ({ trackId }) => <StandaloneEffectTab element={element} trackId={trackId} />,
  };
}

function getTextConfig({ element }: { element: TextElement }): ElementPropertiesConfig {
  return {
    defaultTab: "text",
    tabs: [buildTextTab({ element }), buildTransformTab({ element }), buildBlendingTab({ element })],
  };
}

function getVideoConfig({
  element,
  mediaAsset,
}: {
  element: VideoElement;
  mediaAsset: MediaAsset | undefined;
}): ElementPropertiesConfig {
  const showAudioTab = mediaAsset?.hasAudio !== false;
  return {
    defaultTab: "transform",
    tabs: [
      buildTransformTab({ element }),
      ...(showAudioTab ? [buildAudioTab({ element })] : []),
      buildSpeedTab({ element }),
      buildBlendingTab({ element }),
      buildMasksTab({ element }),
      buildClipEffectsTab({ element }),
      buildClipTransitionTab({ element }),
      buildClipFiltersTab({ element }),
    ],
  };
}

function getImageConfig({ element }: { element: ImageElement }): ElementPropertiesConfig {
  return {
    defaultTab: "transform",
    tabs: [
      buildTransformTab({ element }),
      buildBlendingTab({ element }),
      buildMasksTab({ element }),
      buildClipEffectsTab({ element }),
      buildClipTransitionTab({ element }),
      buildClipFiltersTab({ element }),
    ],
  };
}

function getStickerConfig({ element }: { element: StickerElement }): ElementPropertiesConfig {
  return {
    defaultTab: "transform",
    tabs: [buildTransformTab({ element }), buildBlendingTab({ element }), buildClipEffectsTab({ element })],
  };
}

function getGraphicConfig({ element }: { element: GraphicElement }): ElementPropertiesConfig {
  return {
    defaultTab: "graphic",
    tabs: [
      buildGraphicTab({ element }),
      buildTransformTab({ element }),
      buildBlendingTab({ element }),
      buildMasksTab({ element }),
      buildClipEffectsTab({ element }),
    ],
  };
}

function getAudioConfig({ element }: { element: AudioElement }): ElementPropertiesConfig {
  return {
    defaultTab: "audio",
    tabs: [buildAudioTab({ element }), buildSpeedTab({ element })],
  };
}

function getEffectConfig({ element }: { element: EffectElement }): ElementPropertiesConfig {
  return {
    defaultTab: "effects",
    tabs: [buildStandaloneEffectTab({ element })],
  };
}

export function getPropertiesConfig({
  element,
  mediaAssets,
}: {
  element: TimelineElement;
  mediaAssets: MediaAsset[];
}): ElementPropertiesConfig {
  switch (element.type) {
    case "text":
      return getTextConfig({ element });
    case "video": {
      const mediaAsset = mediaAssets.find((a) => a.id === element.mediaId);
      return getVideoConfig({ element, mediaAsset });
    }
    case "image":
      return getImageConfig({ element });
    case "sticker":
      return getStickerConfig({ element });
    case "graphic":
      return getGraphicConfig({ element });
    case "audio":
      return getAudioConfig({ element });
    case "effect":
      return getEffectConfig({ element });
  }
}
