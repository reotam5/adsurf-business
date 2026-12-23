import type { TextBackground } from "../text/background.js";
import { setCanvasLetterSpacing } from "../text/layout.js";
import { FONT_SIZE_SCALE_REFERENCE } from "../text/typography.js";
import { DEFAULTS } from "../timeline/defaults.js";
import type { TextAlign } from "../text/primitives.js";
import { ensureFontsReady, textFontStack } from "../fonts/bundled-fonts.js";
import {
  measureWrappedTextBlock,
  resolvePositionX,
  resolvePositionY,
  wrapSubtitleText,
  type ResolvedSubtitleStyle,
  type SubtitleCanvasContext,
} from "./build-subtitle-text-element.js";

/* Server/MCP subtitle imports persist captions without the font-aware wrap +
 * placement a UI import computes (layout.pending marker). The renderer does
 * NOT wrap at draw time, so the FIRST font-capable surface to open the
 * document (editor session or headless render page) runs this pass with the
 * SAME helpers the UI import uses, then clears the marker. The element
 * converges to the exact shape a UI import produces - wrap widths and
 * positions are identical because the code and font atlas are shared
 * (HIS v9 subtitle parity, re-measure-on-load). */

export interface PendingLayoutElement {
  type?: string;
  params?: Record<string, unknown>;
}

export interface PendingLayoutTrack {
  elements?: PendingLayoutElement[];
}

export interface PendingLayoutScene {
  tracks?: {
    overlay?: PendingLayoutTrack[];
    main?: PendingLayoutTrack;
    audio?: PendingLayoutTrack[];
  };
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// Absence-preserving read: a missing margin param stays UNDEFINED so the
// shared resolvePosition* helpers apply their own defaults (notably
// SUBTITLE_BOTTOM_MARGIN_RATIO for the vertical margin) exactly as a UI
// import would (HIS v10 point 3).
function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** ASYNC (HIS v10 point 2): font readiness is part of the contract. Every
 *  family/weight/style a pending element needs is confirmed loaded BEFORE
 *  any measurement, and a failure THROWS with all markers intact - a
 *  fallback-font measurement never clears layout.pending. Callers surface
 *  the throw as not-ready (editor load failure / render job failure), never
 *  as silently wrong output. */
export async function applyPendingTextLayout({
  scenes,
  canvasSize,
  ctx,
}: {
  scenes: PendingLayoutScene[];
  canvasSize: { width: number; height: number };
  ctx: SubtitleCanvasContext;
}): Promise<number> {
  // Collect requirements from every pending element first.
  const requirements: Array<{ family: string; weight: number; style: "normal" | "italic" }> = [];
  for (const scene of scenes) {
    const t = scene.tracks;
    for (const track of [...(t?.overlay ?? []), ...(t?.main ? [t.main] : []), ...(t?.audio ?? [])]) {
      for (const element of track.elements ?? []) {
        const p = element?.params;
        if (element?.type !== "text" || !p || p["layout.pending"] !== true) continue;
        requirements.push({
          family: String(p.fontFamily ?? "Arial"),
          weight: String(p.fontWeight ?? "bold") === "bold" ? 700 : 400,
          style: p.fontStyle === "italic" ? "italic" : "normal",
        });
      }
    }
  }

  if (requirements.length === 0) return 0;
  await ensureFontsReady({ requirements }); // throws; markers untouched

  let laidOut = 0;
  for (const scene of scenes) {
    const sceneTracks = scene.tracks;
    const trackList: PendingLayoutTrack[] = [
      ...(sceneTracks?.overlay ?? []),
      ...(sceneTracks?.main ? [sceneTracks.main] : []),
      ...(sceneTracks?.audio ?? []),
    ];
    for (const track of trackList) {
      for (const element of track.elements ?? []) {
        const params = element?.params;
        if (element?.type !== "text" || !params) continue;
        if (params["layout.pending"] !== true) continue;

        const placement: ResolvedSubtitleStyle["placement"] = {
          verticalAlign: (params["layout.placement.verticalAlign"] ?? "bottom") as "top" | "middle" | "bottom",
          marginLeftRatio: readOptionalNumber(params["layout.placement.marginLeftRatio"]),
          marginRightRatio: readOptionalNumber(params["layout.placement.marginRightRatio"]),
          marginVerticalRatio: readOptionalNumber(params["layout.placement.marginVerticalRatio"]),
        };
        const maxWidth = readNumber(params["layout.maxWidth"], canvasSize.width * 0.8);
        const fontFamily = String(params.fontFamily ?? "Arial");
        const fontWeight = String(params.fontWeight ?? "bold");
        const fontStyle = params.fontStyle === "italic" ? "italic" : "normal";
        const fontSize = readNumber(params.fontSize, 5);
        const textAlign = (params.textAlign ?? "center") as TextAlign;
        const letterSpacing = readNumber(params.letterSpacing, DEFAULTS.text.letterSpacing);
        const lineHeight = readNumber(params.lineHeight, DEFAULTS.text.lineHeight);
        const background: TextBackground = {
          ...DEFAULTS.text.background,
          enabled: params["background.enabled"] === true,
          color: String(params["background.color"] ?? DEFAULTS.text.background.color),
          cornerRadius: readNumber(params["background.cornerRadius"], DEFAULTS.text.background.cornerRadius ?? 0),
          paddingX: readNumber(params["background.paddingX"], DEFAULTS.text.background.paddingX ?? 0),
          paddingY: readNumber(params["background.paddingY"], DEFAULTS.text.background.paddingY ?? 0),
          offsetX: readNumber(params["background.offsetX"], DEFAULTS.text.background.offsetX ?? 0),
          offsetY: readNumber(params["background.offsetY"], DEFAULTS.text.background.offsetY ?? 0),
        };

        const scaledFontSize = fontSize * (canvasSize.height / FONT_SIZE_SCALE_REFERENCE);
        ctx.font = `${fontStyle} ${fontWeight} ${scaledFontSize}px ${textFontStack({ fontFamily })}`;
        setCanvasLetterSpacing({ ctx, letterSpacingPx: letterSpacing });

        const content = wrapSubtitleText({
          ctx,
          text: String(params.content ?? ""),
          maxWidth,
        });
        const measurement = measureWrappedTextBlock({
          ctx,
          content,
          canvasHeight: canvasSize.height,
          textAlign,
          background,
          fontSize,
          lineHeight,
        });

        params.content = content;
        params["transform.positionX"] = resolvePositionX({
          canvasWidth: canvasSize.width,
          textAlign,
          placement,
          visualRect: measurement.visualRect,
        });
        params["transform.positionY"] = resolvePositionY({
          canvasHeight: canvasSize.height,
          placement,
          visualRect: measurement.visualRect,
        });
        delete params["layout.pending"];
        delete params["layout.maxWidth"];
        delete params["layout.placement.verticalAlign"];
        delete params["layout.placement.marginLeftRatio"];
        delete params["layout.placement.marginRightRatio"];
        delete params["layout.placement.marginVerticalRatio"];
        laidOut += 1;
      }
    }
  }

  return laidOut;
}
