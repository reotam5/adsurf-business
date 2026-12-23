import { buildGraphicParams } from "./graphic-element.js";
// document-ops.ts - THE canonical op reducer for the 48-op vocabulary.
//
// Architecture (owner-directed, 2026-11-15 3:32): ONE canonical document
// reducer owns operation semantics; BOTH the UI Command wrappers and the
// server (app/video-edit.ts edit_video_edit) route through it where feasible.
// This is not a second applicator mirroring EditorCore effects - it is the
// single source of op semantics. Fork-native commands whose effects involve
// media decode, audio buffers, playback time or undo gesture machinery keep
// their EditorCore implementations for now; each such op gets an explicit
// alignment audit (SCOPE-LEDGER) comparing its mutation to this reducer, and
// any mismatch is a bug to fix, not tolerated drift. UI commands for the ops
// implemented here are being reworked to call this reducer and derive undo
// from the before/after pair, so UI and MCP can never silently differ.
//
// Pure: no EditorCore/DOM/audio imports; every op returns a new document
// (structural sharing), so the same call computes both the UI state update
// and the undo snapshot.
//
// Document shape (serialized project): {
//   version: number,
//   scenes: [{ id, name, isMain, tracks: { main: VideoTrack, overlay: Track[] } }],
//   settings: object
// }
// (Track/element field names mirror timeline/types.ts exactly.)
//
// COVERAGE (first tranche, 2026-11-15): 17 of 48 implemented - the clip,
// track, transition, filter and text-insert vocabulary. The remaining 31
// throw unsupported_op explicitly (never a silent no-op); they are queued
// build items in SCOPE-LEDGER.md. Anything not implemented is REJECTED, so
// an MCP edit can never half-apply.
import { buildDefaultMaskInstance, masksRegistry, registerDefaultMasks } from "../masks/index.js";
import type { MaskType } from "../masks/types.js";
import { validateMaskParamPatch } from "./mask-params.js";
import { TICKS_PER_SECOND } from "./time-core.js";
import type { TimelineTrack, VideoTrack, OverlayTrack, SceneTracks } from "../timeline/types.js";
import {
  transitionsRegistry,
  findTransitionPredecessor,
  TRANSITION_PREDECESSOR_ERROR_CODE,
  transitionPredecessorMessage,
  transitionPredecessorType,
  registerDefaultTransitions,
} from "../transitions/index.js";
import { filtersRegistry } from "../filters/registry.js";
import { registerDefaultFilters } from "../filters/definitions/index.js";
import { buildDefaultParamValues } from "../params/registry.js";
import { effectsRegistry } from "../effects/registry.js";
import { registerDefaultEffects } from "../effects/definitions/index.js";
import { resolveAnimationTarget } from "../timeline/animation-targets.js";
import { isVisualElement } from "../timeline/element-utils.js";
import {
  upsertPathKeyframe,
  removeElementKeyframe,
  retimeElementKeyframe,
  updateScalarKeyframeCurve,
} from "../animation/keyframes.js";
import { hasKeyframesForPath } from "../animation/keyframe-query.js";
import { isMaskableElement } from "../timeline/element-utils.js";
import { insertPointOnFreeformSegment } from "../masks/freeform/definition.js";
import { removeFreeformPathPoints, getFreeformPathClosedStateAfterPointRemoval } from "../masks/freeform/path.js";
import type { ElementBounds } from "../preview/element-bounds.js";
import { parseSubtitleFile } from "../subtitles/parse.js";
import { buildSubtitleTextElement } from "../subtitles/build-subtitle-text-element.js";
import { normalizeVedDocumentFps } from "./ved-render-bounds.js";
import {
  buildSeparatedAudioElement,
  canExtractSourceAudio,
  isSourceAudioSeparated,
} from "../timeline/audio-separation/index.js";
import { resolveTrackPlacement, applyPlacement, enforceMainTrackStart } from "../timeline/placement/index.js";
import { cloneAnimations } from "../animation/keyframes.js";
import { getKeyframeAtTime } from "../animation/keyframe-query.js";
import { buildEffectParamPath, removeEffectParamKeyframe } from "../animation/effect-param-channel.js";
import { mediaTime, type MediaTime } from "./time-core.js";
import type { AnimationPath, AnimationInterpolation } from "../animation/types.js";
import type { ParamValue } from "../params/index.js";
import type { ScalarCurveKeyframePatch } from "../animation/types.js";
import { VISUAL_ELEMENT_TYPES } from "../timeline/types.js";
import type { ParamValues } from "../params/index.js";

// Runs in BOTH the browser bundle and the server worker: no node:* imports.
const newId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class DocumentOpError extends Error {
  constructor(
    public readonly code: "invalid_request" | "not_found" | "unsupported_op" | "transition_predecessor_invalid",
    message: string,
  ) {
    super(message);
  }
}

// Structural scene shape: satisfied by both live TScene and SerializedScene
// (the reducer never touches dates/bookmarks).
type Bookmark = { time: number; note?: string; color?: string; duration?: number };

type DocScene = { id: string; isMain: boolean; name?: string; tracks: SceneTracks; bookmarks?: Bookmark[] };

type Doc = { version?: number; scenes?: DocScene[]; settings?: Record<string, unknown> };

type Op = { op: string } & Record<string, unknown>;

const IMPLEMENTED = new Set([
  "clip.insert",
  "clip.move",
  "clip.split",
  "clip.delete",
  "clip.duplicate",
  "clip.update",
  "track.add",
  "track.remove",
  "track.toggle_mute",
  "track.toggle_visibility",
  "transition.add",
  "transition.update",
  "transition.remove",
  "filter.add",
  "filter.update_params",
  "filter.remove",
  "filter.reorder",
  "filter.toggle",
  "text.add",
  // wasm-free tranche 2 (2026-11-15): effects, scenes/bookmarks, project
  // settings, media map, subtitle cue. All chains verified free of @/wasm
  // VALUE imports (types only), so the API server can load this module.
  "effect.add",
  "effect.update_params",
  "effect.remove",
  "effect.reorder",
  "effect.toggle",
  "scene.create",
  "scene.delete",
  "scene.rename",
  "scene.toggle_bookmark",
  "scene.remove_bookmark",
  "scene.update_bookmark",
  "scene.move_bookmark",
  "project.update_settings",
  "media.add_asset",
  "media.remove_asset",
  "subtitle.update_cue",
  // keyframes (pure-core tranche: same animation helpers the commands call)
  "keyframe.upsert",
  "keyframe.remove",
  "keyframe.retime",
  "keyframe.update_curve",
  "keyframe.upsert_effect_param",
  "keyframe.remove_effect_param",
  "mask.add",
  "mask.update_params",
  "mask.remove",
  "mask.toggle_inverted",
  "mask.insert_freeform_point",
  "mask.delete_freeform_points",
  "clip.toggle_source_audio_separation",
  "subtitle.import",
  "timeline.paste",
  "timeline.paste_keyframes",
]);

function bad(msg: string): never {
  throw new DocumentOpError("invalid_request", msg);
}

function notFound(msg: string): never {
  throw new DocumentOpError("not_found", msg);
}

const num = (v: unknown, what: string): number =>
  typeof v === "number" && Number.isFinite(v) ? v : bad(`${what} が不正です。`);

const str = (v: unknown, what: string): string => (typeof v === "string" && v ? v : bad(`${what} が不正です。`));

function activeScene(doc: Doc): DocScene {
  const scenes = doc.scenes ?? [];
  const scene = scenes.find((s) => s.isMain) ?? scenes[0];
  if (!scene) notFound("シーンが見つかりません。");
  return scene;
}

function findTrack(scene: DocScene, trackId: string): TimelineTrack {
  if (scene.tracks.main.id === trackId) return scene.tracks.main;
  const track = [...scene.tracks.overlay, ...(scene.tracks.audio ?? [])].find((t) => t.id === trackId);
  if (!track) notFound("トラックが見つかりません。");
  return track;
}

function findElement(
  scene: DocScene,
  trackId: string,
  elementId: string,
): { track: TimelineTrack; index: number; element: any } {
  const track = findTrack(scene, trackId);
  const index = (track.elements as any[]).findIndex((e) => e.id === elementId);
  if (index < 0) notFound("要素が見つかりません。");
  return { track, index, element: (track.elements as any[])[index] };
}

function allTracks(scene: DocScene): TimelineTrack[] {
  return [scene.tracks.main, ...scene.tracks.overlay, ...(scene.tracks.audio ?? [])];
}

// Rebuild a scene with one track replaced (structural sharing).
function withTrack(scene: DocScene, next: TimelineTrack): DocScene {
  if (scene.tracks.main.id === next.id) {
    return { ...scene, tracks: { ...scene.tracks, main: next as VideoTrack } };
  }

  return {
    ...scene,
    tracks: {
      ...scene.tracks,
      // next matched an overlay track id, so it IS an overlay track here
      // (the union type cannot express that control-flow fact).
      overlay: scene.tracks.overlay.map((t) => (t.id === next.id ? (next as OverlayTrack) : t)),
      audio: (scene.tracks.audio ?? []).map((t) => (t.id === next.id ? (next as typeof t) : t)),
    },
  };
}

function withScene(doc: Doc, next: DocScene): Doc {
  return { ...doc, scenes: (doc.scenes ?? []).map((s) => (s.id === next.id ? next : s)) };
}

// --- tranche-2 helpers ------------------------------------------------------
// MediaTime ticks come from the SHARED pure core (platform/time-core.ts):
// the server, the browser barrel and the headless page use ONE source of
// tick math - no mirrored constant, no wasm import into the API.
// Frame snapping mirrors the fork's wasm roundToFrame: frame-index round-trip.
function roundToFrameTicks(time: number, fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) bad("FPSが不正です。");
  const frame = Math.round((time * fps) / TICKS_PER_SECOND);
  return Math.round((frame * TICKS_PER_SECOND) / fps);
}

function sceneFps(doc: Doc): number {
  const fps = (doc.settings as { fps?: unknown } | undefined)?.fps;
  if (typeof fps === "object" && fps !== null) {
    const { numerator, denominator } = fps as { numerator?: unknown; denominator?: unknown };
    if (typeof numerator === "number" && typeof denominator === "number" && denominator > 0) {
      const value = numerator / denominator;
      if (Number.isFinite(value) && value > 0) return value;
    }
  }

  return typeof fps === "number" && Number.isFinite(fps) && fps > 0 ? fps : 30;
}

function bookmarkOpScene(doc: Doc, op: Op): DocScene {
  if (typeof op.sceneId === "string" && op.sceneId) {
    const scene = (doc.scenes ?? []).find((sc) => sc.id === op.sceneId);
    if (!scene) notFound("シーンが見つかりません。");
    return scene as DocScene;
  }

  return activeScene(doc) as DocScene;
}

function findEffect(element: any, effectId: string): { effects: any[]; index: number } {
  const effects: any[] = Array.isArray(element.effects) ? [...element.effects] : [];
  const index = effects.findIndex((e) => e?.id === effectId);
  if (index < 0) notFound("エフェクトが見つかりません。");
  return { effects, index };
}

function applyOne(doc: Doc, op: Op): Doc {
  const scene = activeScene(doc);
  switch (op.op) {
    case "clip.insert": {
      const trackId = str(op.trackId, "trackId");
      const element = op.element as Record<string, unknown>;
      if (!element || typeof element !== "object") bad("element が不正です。");
      const track = findTrack(scene, trackId);
      let graphicParams: ParamValues | undefined;
      if (element.type === "graphic") {
        if (track.type !== "graphic") bad("Graphic elements require a graphic track");
        const definitionId = str(element.definitionId, "definitionId");
        try {
          graphicParams = buildGraphicParams(definitionId, element.params);
        } catch (error) {
          bad(error instanceof Error ? error.message : "Invalid graphic definition");
        }
      } else if (element.definitionId !== undefined) bad("definitionId is only valid for graphic elements");

      const id = typeof element.id === "string" && element.id ? element.id : newId();
      if (allTracks(scene).some((t) => (t.elements as any[]).some((e) => e.id === id))) bad("要素IDが重複しています。");
      const nextEl = {
        trimStart: 0,
        trimEnd: 0,
        params: {},
        ...element,
        id,
        duration: num(element.duration, "element.duration"),
        startTime: num(element.startTime, "element.startTime"),
      };
      if (graphicParams) nextEl.params = graphicParams;
      // Normalize after the spread: explicit undefined/absent trims are 0.
      if (typeof nextEl.trimStart !== "number" || !Number.isFinite(nextEl.trimStart) || nextEl.trimStart < 0)
        nextEl.trimStart = 0;
      if (typeof nextEl.trimEnd !== "number" || !Number.isFinite(nextEl.trimEnd) || nextEl.trimEnd < 0)
        nextEl.trimEnd = 0;
      return withScene(doc, withTrack(scene, { ...track, elements: [...(track.elements as any[]), nextEl] as never }));
    }
    case "clip.move": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const startTime = num(op.startTime, "startTime");
      const targetTrackId = typeof op.toTrackId === "string" ? op.toTrackId : track.id;
      const moved = { ...element, startTime };
      if (targetTrackId === track.id) {
        return withScene(
          doc,
          withTrack(scene, {
            ...track,
            elements: (track.elements as any[]).map((e) => (e.id === moved.id ? moved : e)) as never,
          }),
        );
      }

      const target = findTrack(scene, targetTrackId);
      const afterRemove = withTrack(scene, {
        ...track,
        elements: (track.elements as any[]).filter((e) => e.id !== moved.id) as never,
      });
      return withScene(
        doc,
        withTrack(afterRemove, { ...target, elements: [...(target.elements as any[]), moved] as never }),
      );
    }
    case "clip.split": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const at = num(op.at, "at"); // offset from element start, in MediaTime ticks (same unit as duration)
      if (!Number.isInteger(at)) bad("分割位置は整数のMediaTimeで指定してください。");
      const { track, element } = findElement(scene, trackId, elementId);
      if (at <= 0 || at >= element.duration) bad("分割位置が要素の範囲外です。");
      // Fork trim semantics (timeline/update-pipeline.ts): trimStart/trimEnd
      // are AMOUNTS trimmed off each end of the source; the visible source
      // span is sourceDuration - trimStart - trimEnd. At rate 1 that span
      // equals duration; when the element plays at another rate, scale the
      // split point into source ticks (rate = visibleSpan / duration).
      const visibleSpan =
        typeof element.sourceDuration === "number"
          ? element.sourceDuration - element.trimStart - element.trimEnd
          : element.duration;
      if (visibleSpan <= 0) bad("この要素は分割できません。");
      const sourceAt = Math.round(at * (visibleSpan / element.duration));
      if (sourceAt <= 0 || sourceAt >= visibleSpan) bad("分割位置が要素の範囲外です。");
      const left = { ...element, duration: at, trimEnd: element.trimEnd + (visibleSpan - sourceAt) };
      const right = {
        ...element,
        id: typeof op.newId === "string" && op.newId ? op.newId : newId(),
        startTime: element.startTime + at,
        duration: element.duration - at,
        trimStart: element.trimStart + sourceAt,
        transitionIn: undefined, // a split tail never inherits the entry transition
      };
      const elements = (track.elements as any[]).flatMap((e) => (e.id === elementId ? [left, right] : [e]));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "clip.delete": {
      const { track, elementId } = (() => {
        const tid = str(op.trackId, "trackId");
        const eid = str(op.elementId, "elementId");
        findElement(scene, tid, eid);
        return { track: findTrack(scene, tid), elementId: eid };
      })();
      return withScene(
        doc,
        withTrack(scene, { ...track, elements: (track.elements as any[]).filter((e) => e.id !== elementId) as never }),
      );
    }
    case "clip.duplicate": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const copy = {
        ...element,
        id: newId(),
        startTime: element.startTime + element.duration,
        name: `${element.name} (copy)`,
      };
      return withScene(doc, withTrack(scene, { ...track, elements: [...(track.elements as any[]), copy] as never }));
    }
    case "clip.update": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      // Whitelisted patch fields only - ids/types are immutable here.
      const allowed = new Set([
        "name",
        "startTime",
        "duration",
        "trimStart",
        "trimEnd",
        "hidden",
        "muted",
        "params",
        "retime",
        "isSourceAudioEnabled",
        "sourceDuration",
      ]);
      for (const k of Object.keys(patch)) if (!allowed.has(k)) bad(`patch フィールド ${k} は許可されていません。`);
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) => (e.id === element.id ? { ...e, ...patch } : e)) as never,
        }),
      );
    }
    case "track.add": {
      const type = str(op.type, "type");
      const id = newId();
      const base = {
        id: typeof op.id === "string" && op.id ? op.id : id,
        name: typeof op.name === "string" ? op.name : type,
        elements: [],
      };
      const track =
        type === "video"
          ? { ...base, type, muted: false, hidden: false }
          : type === "audio"
            ? { ...base, type, muted: false }
            : { ...base, type, hidden: false };
      return withScene(doc, {
        ...scene,
        tracks: {
          ...scene.tracks,
          overlay: type === "audio" ? scene.tracks.overlay : [...scene.tracks.overlay, track as never],
          audio: type === "audio" ? [...(scene.tracks.audio ?? []), track as never] : (scene.tracks.audio ?? []),
        },
      });
    }
    case "track.remove": {
      const trackId = str(op.trackId, "trackId");
      if (scene.tracks.main.id === trackId) bad("メイントラックは削除できません。");
      findTrack(scene, trackId);
      return withScene(doc, {
        ...scene,
        tracks: {
          ...scene.tracks,
          overlay: scene.tracks.overlay.filter((t) => t.id !== trackId),
          audio: (scene.tracks.audio ?? []).filter((t) => t.id !== trackId),
        },
      });
    }
    case "track.toggle_mute": {
      const track = findTrack(scene, str(op.trackId, "trackId"));
      if (!("muted" in track)) bad("このトラックはミュートできません。");
      return withScene(doc, withTrack(scene, { ...track, muted: !(track as any).muted } as never));
    }
    case "track.toggle_visibility": {
      const track = findTrack(scene, str(op.trackId, "trackId"));
      if (!("hidden" in track)) bad("このトラックは非表示にできません。");
      return withScene(doc, withTrack(scene, { ...track, hidden: !(track as any).hidden } as never));
    }
    case "transition.add": {
      registerDefaultTransitions();
      const type = str(op.type, "type");
      if (!transitionsRegistry.has(type)) bad(`未知のトランジションです: ${type}`);
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (element.type !== "video" && element.type !== "image")
        bad("トランジションは映像/画像要素にのみ適用できます。");
      // Handle-less model: exact adjacency required (predecessor end == start).
      const predecessor = findTransitionPredecessor({ elements: track.elements as any[], elementId: element.id });
      if (!predecessor)
        throw new DocumentOpError(
          TRANSITION_PREDECESSOR_ERROR_CODE,
          transitionPredecessorMessage(transitionPredecessorType(track.elements as any[], element.id)),
        );
      const duration = num(op.duration, "duration");
      if (duration <= 0 || duration > element.duration) bad("トランジションの長さはクリップ内に収める必要があります。");
      const definition = transitionsRegistry.get(type);
      const instance = {
        id: typeof op.id === "string" && op.id ? op.id : newId(),
        type,
        duration,
        params: { ...buildDefaultParamValues(definition.params), ...((op.params ?? {}) as ParamValues) },
      };
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id ? { ...e, transitionIn: instance } : e,
          ) as never,
        }),
      );
    }
    case "transition.update": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (!element.transitionIn) notFound("トランジションが見つかりません。");
      if (!findTransitionPredecessor({ elements: track.elements as any[], elementId: element.id }))
        throw new DocumentOpError(
          TRANSITION_PREDECESSOR_ERROR_CODE,
          transitionPredecessorMessage(transitionPredecessorType(track.elements as any[], element.id)),
        );
      const patch = (op.patch ?? {}) as Record<string, unknown>;
      const allowed = new Set(["type", "duration", "params"]);
      for (const k of Object.keys(patch)) if (!allowed.has(k)) bad(`patch フィールド ${k} は許可されていません。`);
      registerDefaultTransitions();
      const type = patch.type !== undefined ? str(patch.type, "type") : element.transitionIn.type;
      if (!transitionsRegistry.has(type)) bad(`未知のトランジションです: ${type}`);
      const defaults =
        type !== element.transitionIn.type
          ? buildDefaultParamValues(transitionsRegistry.get(type).params)
          : element.transitionIn.params;
      const nextTransition = {
        ...element.transitionIn,
        type,
        params: defaults,
        ...(patch.duration !== undefined ? { duration: num(patch.duration, "duration") } : {}),
        ...(patch.params !== undefined ? { params: { ...defaults, ...(patch.params as ParamValues) } } : {}),
      };
      if (nextTransition.duration <= 0 || nextTransition.duration > element.duration)
        bad("トランジションの長さはクリップ内に収める必要があります。");
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id ? { ...e, transitionIn: nextTransition } : e,
          ) as never,
        }),
      );
    }
    case "transition.remove": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id ? { ...e, transitionIn: undefined } : e,
          ) as never,
        }),
      );
    }
    case "filter.add": {
      registerDefaultFilters();
      const type = str(op.type, "type");
      if (!filtersRegistry.has(type)) bad(`未知のフィルターです: ${type}`);
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (element.type !== "video" && element.type !== "image") bad("フィルターは映像/画像要素にのみ適用できます。");
      const definition = filtersRegistry.get(type);
      const filter = {
        id: typeof op.filterId === "string" && op.filterId ? op.filterId : newId(),
        type,
        enabled: op.enabled !== false,
        params: { ...buildDefaultParamValues(definition.params), ...((op.params ?? {}) as ParamValues) },
      };
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id ? { ...e, filters: [...(e.filters ?? []), filter] } : e,
          ) as never,
        }),
      );
    }
    case "filter.update_params": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const filterId = str(op.filterId, "filterId");
      if (!(element.filters ?? []).some((f: any) => f.id === filterId)) notFound("フィルターが見つかりません。");
      const params = (op.params ?? {}) as Record<string, unknown>;
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id
              ? {
                  ...e,
                  filters: e.filters.map((f: any) =>
                    f.id === filterId ? { ...f, params: { ...f.params, ...params } } : f,
                  ),
                }
              : e,
          ) as never,
        }),
      );
    }
    case "filter.toggle": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const filterId = str(op.filterId, "filterId");
      if (!(element.filters ?? []).some((f: any) => f.id === filterId)) notFound("フィルターが見つかりません。");
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id
              ? { ...e, filters: e.filters.map((f: any) => (f.id === filterId ? { ...f, enabled: !f.enabled } : f)) }
              : e,
          ) as never,
        }),
      );
    }
    case "filter.remove": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const filterId = str(op.filterId, "filterId");
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) =>
            e.id === element.id ? { ...e, filters: (e.filters ?? []).filter((f: any) => f.id !== filterId) } : e,
          ) as never,
        }),
      );
    }
    case "filter.reorder": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const filterId = str(op.filterId, "filterId");
      const filters = [...(element.filters ?? [])];
      const from = filters.findIndex((f: any) => f.id === filterId);
      if (from < 0) notFound("フィルターが見つかりません。");
      const to = Math.max(0, Math.min(filters.length - 1, num(op.newIndex, "newIndex")));
      const [moved] = filters.splice(from, 1);
      filters.splice(to, 0, moved);
      return withScene(
        doc,
        withTrack(scene, {
          ...track,
          elements: (track.elements as any[]).map((e) => (e.id === element.id ? { ...e, filters } : e)) as never,
        }),
      );
    }
    case "text.add": {
      let working = scene;
      let track: TimelineTrack | undefined;
      if (typeof op.trackId === "string" && op.trackId) {
        track = findTrack(working, op.trackId);
        if (track.type !== "text") bad("テキスト要素はテキストトラックにのみ追加できます。");
      } else {
        track = working.tracks.overlay.find((t) => t.type === "text");
        if (!track) {
          const created = {
            id: newId(),
            name: "text",
            type: "text" as const,
            elements: [],
            hidden: false,
          };
          working = {
            ...working,
            tracks: { ...working.tracks, overlay: [created, ...working.tracks.overlay] as never },
          };
          track = created as TimelineTrack;
        }
      }

      const element = {
        id: typeof op.id === "string" && op.id ? op.id : newId(),
        type: "text" as const,
        name: typeof op.name === "string" ? op.name : "Text",
        startTime: num(op.startTime, "startTime"),
        duration: num(op.duration, "duration"),
        trimStart: 0,
        trimEnd: 0,
        params: (op.params ?? (typeof op.content === "string" ? { content: op.content } : {})) as Record<
          string,
          unknown
        >,
      };
      return withScene(
        doc,
        withTrack(working, { ...track!, elements: [...(track!.elements as any[]), element] as never }),
      );
    }
    // --- effects (fork Effect = { id, type, params, enabled } on visual elements) ---
    case "effect.add": {
      registerDefaultEffects(); // lazy, same idiom as filters/transitions above
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (!VISUAL_ELEMENT_TYPES.includes(element.type)) bad("この要素にはエフェクトを追加できません。");
      const type = str(op.type, "type");
      const definition = effectsRegistry.get(type);
      if (!definition) bad("不明なエフェクトです。");
      const effect = {
        id: typeof op.effectId === "string" && op.effectId ? op.effectId : newId(),
        type,
        params: (op.params as Record<string, unknown>) ?? buildDefaultParamValues(definition.params),
        enabled: typeof op.enabled === "boolean" ? op.enabled : true,
      };
      const effects = [...(Array.isArray(element.effects) ? element.effects : []), effect];
      const nextEl = { ...element, effects };
      const elements = (track.elements as any[]).map((e) => (e.id === element.id ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "effect.update_params": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const { effects, index } = findEffect(element, str(op.effectId, "effectId"));
      effects[index] = {
        ...effects[index],
        params: { ...effects[index].params, ...(op.params as Record<string, unknown>) },
      };
      const nextEl = { ...element, effects };
      const elements = (track.elements as any[]).map((e) => (e.id === element.id ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "effect.remove": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const { effects, index } = findEffect(element, str(op.effectId, "effectId"));
      effects.splice(index, 1);
      const nextEl = { ...element, effects };
      const elements = (track.elements as any[]).map((e) => (e.id === element.id ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "effect.reorder": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const { effects, index } = findEffect(element, str(op.effectId, "effectId"));
      const to = num(op.newIndex, "newIndex");
      if (!Number.isInteger(to) || to < 0 || to >= effects.length) bad("newIndex が不正です。");
      const [moved] = effects.splice(index, 1);
      effects.splice(to, 0, moved);
      const nextEl = { ...element, effects };
      const elements = (track.elements as any[]).map((e) => (e.id === element.id ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "effect.toggle": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      const { effects, index } = findEffect(element, str(op.effectId, "effectId"));
      effects[index] = { ...effects[index], enabled: !effects[index].enabled };
      const nextEl = { ...element, effects };
      const elements = (track.elements as any[]).map((e) => (e.id === element.id ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    // --- scenes (fork TScene: { id, name, isMain, tracks, bookmarks, createdAt, updatedAt }) ---
    case "scene.create": {
      // Mirrors buildDefaultScene (timeline/scenes.ts): main video track +
      // empty overlay + empty bookmarks; createdAt/updatedAt serialized as ISO.
      const name = str(op.name, "name");
      const isMain = op.isMain === true;
      if (isMain && (doc.scenes ?? []).some((sc) => sc.isMain)) bad("メインシーンは既に存在します。");
      const now = new Date().toISOString();
      const created = {
        id: typeof op.id === "string" && op.id ? op.id : newId(),
        name,
        isMain,
        tracks: {
          overlay: [],
          main: { id: newId(), name: "Main Track", type: "video", elements: [], muted: false, hidden: false },
        },
        bookmarks: [],
        createdAt: now,
        updatedAt: now,
      };
      return { ...doc, scenes: [...(doc.scenes ?? []), created as never] };
    }
    case "scene.delete": {
      const sceneId = str(op.sceneId, "sceneId");
      const target = (doc.scenes ?? []).find((sc) => sc.id === sceneId);
      if (!target) notFound("シーンが見つかりません。");
      if (target.isMain) bad("メインシーンは削除できません。"); // canDeleteScene
      const scenes = (doc.scenes ?? []).filter((sc) => sc.id !== sceneId);
      if (!scenes.length) bad("最後のシーンは削除できません。");
      // getFallbackSceneAfterDelete: keep current if it survives, else main, else first.
      let currentSceneId = (doc as { currentSceneId?: string }).currentSceneId;
      if (currentSceneId === sceneId) {
        currentSceneId = (scenes.find((sc) => sc.isMain) ?? scenes[0]).id;
      }

      return { ...doc, scenes, currentSceneId } as Doc;
    }
    case "scene.rename": {
      const sceneId = str(op.sceneId, "sceneId");
      const name = str(op.name, "name");
      if (!(doc.scenes ?? []).some((sc) => sc.id === sceneId)) notFound("シーンが見つかりません。");
      return { ...doc, scenes: (doc.scenes ?? []).map((sc) => (sc.id === sceneId ? { ...sc, name } : sc)) };
    }
    // --- bookmarks (mirrors timeline/bookmarks/utils.ts; times frame-snapped) ---
    case "scene.toggle_bookmark": {
      const target = bookmarkOpScene(doc, op);
      const frameTime = roundToFrameTicks(num(op.time, "time"), sceneFps(doc));
      const bookmarks: Bookmark[] = Array.isArray(target.bookmarks) ? [...target.bookmarks] : [];
      const index = bookmarks.findIndex((b) => b.time === frameTime);
      const next =
        index >= 0
          ? bookmarks.filter((_, i) => i !== index)
          : [...bookmarks, { time: frameTime }].sort((a, b) => a.time - b.time);
      return withScene(doc, { ...target, bookmarks: next });
    }
    case "scene.remove_bookmark": {
      const target = bookmarkOpScene(doc, op);
      const frameTime = roundToFrameTicks(num(op.time, "time"), sceneFps(doc));
      const bookmarks: Bookmark[] = Array.isArray(target.bookmarks) ? target.bookmarks : [];
      return withScene(doc, { ...target, bookmarks: bookmarks.filter((b) => b.time !== frameTime) });
    }
    case "scene.update_bookmark": {
      const target = bookmarkOpScene(doc, op);
      const frameTime = roundToFrameTicks(num(op.time, "time"), sceneFps(doc));
      const bookmarks: Bookmark[] = Array.isArray(target.bookmarks) ? [...target.bookmarks] : [];
      const index = bookmarks.findIndex((b) => b.time === frameTime);
      if (index < 0) notFound("ブックマークが見つかりません。");
      const patch: Partial<Bookmark> = {};
      if (op.note !== undefined) patch.note = String(op.note);
      if (op.color !== undefined) patch.color = String(op.color);
      if (op.duration !== undefined) patch.duration = num(op.duration, "duration");
      bookmarks[index] = { ...bookmarks[index], ...patch };
      return withScene(doc, { ...target, bookmarks });
    }
    case "scene.move_bookmark": {
      const target = bookmarkOpScene(doc, op);
      const fps = sceneFps(doc);
      const fromTime = roundToFrameTicks(num(op.fromTime, "fromTime"), fps);
      const toTime = roundToFrameTicks(num(op.toTime, "toTime"), fps);
      const bookmarks: Bookmark[] = Array.isArray(target.bookmarks) ? [...target.bookmarks] : [];
      const index = bookmarks.findIndex((b) => b.time === fromTime);
      if (index < 0) notFound("ブックマークが見つかりません。");
      if (bookmarks.some((b, i) => i !== index && b.time === toTime)) bad("移動先に既にブックマークがあります。");
      bookmarks[index] = { ...bookmarks[index], time: toTime };
      return withScene(doc, { ...target, bookmarks: bookmarks.sort((a, b) => a.time - b.time) });
    }
    // --- project settings (UpdateProjectSettingsCommand: shallow merge) ---
    case "project.update_settings": {
      const patch = (op.settings ?? op) as Record<string, unknown>;
      const current = (doc.settings ?? {}) as Record<string, unknown>;
      const next = { ...current };
      if (patch.fps !== undefined) {
        // Native rational FrameRate (HIS v12 area 2): scalar op input
        // is normalized to n/1; the stored document is never scalar.
        const fps = normalizeVedDocumentFps(patch.fps);
        if (!fps) bad("FPSが不正です。");
        next.fps = fps;
      }

      if (patch.canvasSize !== undefined) {
        const cs = patch.canvasSize as { width?: unknown; height?: unknown };
        const width = num(cs?.width, "canvasSize.width");
        const height = num(cs?.height, "canvasSize.height");
        if (width <= 0 || height <= 0) bad("キャンバスサイズが不正です。");
        next.canvasSize = { width, height };
      }

      if (patch.background !== undefined) next.background = patch.background;
      return { ...doc, settings: next };
    }
    // --- media map (document.mediaAssets: fork mediaId -> OWNED asset UUID) ---
    case "media.add_asset": {
      const list = Array.isArray((doc as { mediaAssets?: unknown }).mediaAssets)
        ? [...((doc as { mediaAssets?: unknown[] }).mediaAssets as unknown[])]
        : [];
      const assetId = str(op.assetId, "assetId");
      const id = typeof op.id === "string" && op.id ? op.id : newId();
      const same = list.find((e: any) => e?.id === id && e?.assetId === assetId);
      if (!same) {
        if (list.some((e: any) => e?.id === id)) bad("メディア参照IDが重複しています。");
        if (list.some((e: any) => e?.assetId === assetId)) bad("このアセットは既に参照されています。");
        list.push({
          id,
          assetId,
          kind: typeof op.kind === "string" ? op.kind : undefined,
          name: typeof op.name === "string" ? op.name : undefined,
        });
      } else if (op.autoAppend !== true) {
        bad("メディア参照IDが重複しています。");
      }

      if (op.autoAppend === true) {
        const old = (doc as { autoAppendedAssetIds?: string[] }).autoAppendedAssetIds ?? [];
        return { ...doc, mediaAssets: list, autoAppendedAssetIds: [...new Set([...old, assetId])] } as Doc;
      }

      return { ...doc, mediaAssets: list } as Doc;
    }
    case "media.remove_asset": {
      const id = str(op.id, "id");
      const list = Array.isArray((doc as { mediaAssets?: unknown }).mediaAssets)
        ? ((doc as { mediaAssets?: unknown[] }).mediaAssets as any[])
        : [];
      if (!list.some((e) => e?.id === id)) notFound("メディア参照が見つかりません。");
      // Orphan protection: an element still bound to this mediaId rejects the removal.
      for (const sc of doc.scenes ?? []) {
        const audioTracks = (sc.tracks as { audio?: Array<{ elements?: unknown[] }> }).audio ?? [];
        for (const t of [sc.tracks.main, ...sc.tracks.overlay, ...audioTracks]) {
          for (const el of (t?.elements as any[]) ?? []) {
            if ((el?.mediaId === id || el?.params?.mediaId === id) && op.cascade !== true)
              bad("このメディアを参照する要素があります。");
          }
        }
      }

      const removeRefs = (track: TimelineTrack) =>
        ({
          ...track,
          elements: (track.elements as any[]).filter((el) => el?.mediaId !== id && el?.params?.mediaId !== id),
        }) as TimelineTrack;
      const scenes =
        op.cascade === true
          ? (doc.scenes ?? []).map((sc) => ({
              ...sc,
              tracks: {
                ...sc.tracks,
                main: removeRefs(sc.tracks.main) as VideoTrack,
                overlay: sc.tracks.overlay.map((track) => removeRefs(track) as OverlayTrack),
                audio: (sc.tracks.audio ?? []).map((track) => removeRefs(track) as typeof track),
              },
            }))
          : doc.scenes;
      return { ...doc, scenes, mediaAssets: list.filter((e) => e?.id !== id) } as Doc;
    }
    // --- subtitle cue (typed alias over the clip.update patch shape) ---
    case "subtitle.update_cue": {
      const { track, index, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (element.type !== "text") bad("字幕キューはテキスト要素です。");
      const patch: Record<string, unknown> = {};
      if (op.startTime !== undefined) patch.startTime = num(op.startTime, "startTime");
      if (op.duration !== undefined) patch.duration = num(op.duration, "duration");
      if (op.content !== undefined) patch.params = { ...(element.params ?? {}), content: String(op.content) };
      if (!Object.keys(patch).length) bad("更新する項目がありません。");
      const nextEl = { ...element, ...patch };
      const elements = (track.elements as any[]).map((e, i) => (i === index ? nextEl : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    // --- keyframes (mirror commands/timeline/element/keyframes/*: the SAME
    // pure animation helpers, bounded to [0, element.duration] identically) ---
    case "keyframe.upsert": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const propertyPath = str(op.propertyPath, "propertyPath") as AnimationPath;
      const rawTime = num(op.time, "time");
      if (!Number.isInteger(rawTime)) bad("キーフレーム時刻は整数のMediaTimeで指定してください。");
      const { track, element } = findElement(scene, trackId, elementId);
      const target = resolveAnimationTarget({ element, path: propertyPath });
      if (!target) bad("そのプロパティはキーフレームを設定できません。");
      const boundedTime = mediaTime({
        ticks: Math.max(0, Math.min(rawTime, typeof element.duration === "number" ? element.duration : 0)),
      });
      const animations = upsertPathKeyframe({
        animations: element.animations,
        propertyPath,
        time: boundedTime,
        value: op.value as ParamValue,
        interpolation: op.interpolation as AnimationInterpolation | undefined,
        keyframeId: typeof op.keyframeId === "string" && op.keyframeId ? op.keyframeId : undefined,
        channelLayout: target.channelLayout,
        coerceValue: target.coerceValue,
      });
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, animations } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "keyframe.remove": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const propertyPath = str(op.propertyPath, "propertyPath") as AnimationPath;
      const keyframeId = str(op.keyframeId, "keyframeId");
      const valueAtPlayhead = (op.valueAtPlayhead ?? null) as ParamValue | null;
      const { track, element } = findElement(scene, trackId, elementId);
      const target = resolveAnimationTarget({ element, path: propertyPath });
      if (!target) bad("そのプロパティはキーフレームを設定できません。");
      const nextAnimations = removeElementKeyframe({ animations: element.animations, propertyPath, keyframeId });
      // Command semantics: clearing the last keyframe persists the playhead
      // value onto the base param (what the user was seeing survives).
      const isChannelNowEmpty = !hasKeyframesForPath({ animations: nextAnimations, propertyPath });
      const baseElement =
        isChannelNowEmpty && valueAtPlayhead !== null ? target.setBaseValue({ value: valueAtPlayhead }) : element;
      const elements = (track.elements as any[]).map((e) =>
        e.id === elementId ? { ...baseElement, animations: nextAnimations } : e,
      );
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "keyframe.retime": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const propertyPath = str(op.propertyPath, "propertyPath") as AnimationPath;
      const keyframeId = str(op.keyframeId, "keyframeId");
      const rawNext = num(op.nextTime, "nextTime");
      if (!Number.isInteger(rawNext)) bad("キーフレーム時刻は整数のMediaTimeで指定してください。");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!resolveAnimationTarget({ element, path: propertyPath }))
        bad("そのプロパティはキーフレームを設定できません。");
      const boundedTime = mediaTime({
        ticks: Math.max(0, Math.min(rawNext, typeof element.duration === "number" ? element.duration : 0)),
      });
      const animations = retimeElementKeyframe({
        animations: element.animations,
        propertyPath,
        keyframeId,
        time: boundedTime,
      });
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, animations } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "keyframe.update_curve": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const propertyPath = str(op.propertyPath, "propertyPath") as AnimationPath;
      const componentKey = str(op.componentKey, "componentKey");
      const keyframeId = str(op.keyframeId, "keyframeId");
      const patch = (op.patch ?? {}) as ScalarCurveKeyframePatch;
      const { track, element } = findElement(scene, trackId, elementId);
      if (!resolveAnimationTarget({ element, path: propertyPath }))
        bad("そのプロパティはキーフレームを設定できません。");
      const animations = updateScalarKeyframeCurve({
        animations: element.animations,
        propertyPath,
        componentKey,
        keyframeId,
        patch,
      });
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, animations } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "keyframe.upsert_effect_param": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const effectId = str(op.effectId, "effectId");
      const paramKey = str(op.paramKey, "paramKey");
      const rawTime = num(op.time, "time");
      if (!Number.isInteger(rawTime)) bad("キーフレーム時刻は整数のMediaTimeで指定してください。");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isVisualElement(element)) bad("エフェクトは映像要素にのみ設定できます。");
      const propertyPath = buildEffectParamPath({ effectId, paramKey });
      const target = resolveAnimationTarget({ element, path: propertyPath });
      if (!target) bad("そのエフェクトパラメータはキーフレームを設定できません。");
      const boundedTime = mediaTime({
        ticks: Math.max(0, Math.min(rawTime, typeof element.duration === "number" ? element.duration : 0)),
      });
      const animations = upsertPathKeyframe({
        animations: element.animations,
        propertyPath,
        time: boundedTime,
        value: op.value as ParamValue,
        interpolation: op.interpolation as AnimationInterpolation | undefined,
        keyframeId: typeof op.keyframeId === "string" && op.keyframeId ? op.keyframeId : undefined,
        channelLayout: target.channelLayout,
        coerceValue: target.coerceValue,
      });
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, animations } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "keyframe.remove_effect_param": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const effectId = str(op.effectId, "effectId");
      const paramKey = str(op.paramKey, "paramKey");
      const keyframeId = str(op.keyframeId, "keyframeId");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isVisualElement(element)) bad("エフェクトは映像要素にのみ設定できます。");
      const animations = removeEffectParamKeyframe({ animations: element.animations, effectId, paramKey, keyframeId });
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, animations } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    // --- masks (mirror commands/timeline/element/masks/*) ---
    case "mask.add": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (!isMaskableElement(element)) bad("マスクは動画・画像・グラフィック要素にのみ設定できます。");
      if ((element.masks ?? []).length) bad("既存のマスクを削除してから追加してください。");
      registerDefaultMasks();
      const maskType = str(op.maskType, "maskType") as MaskType;
      if (!masksRegistry.has(maskType)) bad("マスクの種類が不正です。");
      const size = op.elementSize as { width?: unknown; height?: unknown } | undefined;
      const width = num(size?.width, "elementSize.width"),
        height = num(size?.height, "elementSize.height");
      if (width <= 0 || height <= 0) bad("マスクには実際の要素サイズが必要です。");
      const mask = buildDefaultMaskInstance({ maskType, elementSize: { width, height } });
      if (op.maskId !== undefined) mask.id = str(op.maskId, "maskId");
      let patch;
      try {
        patch = op.params === undefined ? {} : validateMaskParamPatch(maskType, op.params);
      } catch (error) {
        bad(error instanceof Error ? error.message : "マスクの設定が不正です。");
      }

      const nextMask = { ...mask, params: { ...mask.params, ...patch } };
      const elements = track.elements.map((e) => (e.id === element.id ? { ...e, masks: [nextMask] } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "mask.update_params": {
      const { track, element } = findElement(scene, str(op.trackId, "trackId"), str(op.elementId, "elementId"));
      if (!isMaskableElement(element)) bad("マスクを設定できない要素です。");
      const maskId = str(op.maskId, "maskId");
      const target = (element.masks ?? []).find((mask) => mask.id === maskId);
      if (!target) notFound("マスクが見つかりません。");
      let patch;
      try {
        patch = validateMaskParamPatch(target.type, op.patch, target.params);
      } catch (error) {
        bad(error instanceof Error ? error.message : "マスクの設定が不正です。");
      }

      if (!Object.keys(patch).length) bad("更新するマスク設定がありません。");
      const masks = (element.masks ?? []).map((mask) =>
        mask.id === maskId ? { ...mask, params: { ...mask.params, ...patch } } : mask,
      );
      const elements = track.elements.map((e) => (e.id === element.id ? { ...e, masks } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "mask.remove": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const maskId = str(op.maskId, "maskId");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isMaskableElement(element)) bad("マスクは動画・画像・グラフィック要素にのみ設定できます。");
      const masks = (element.masks ?? []) as any[];
      if (!masks.some((m) => m?.id === maskId)) notFound("マスクが見つかりません。");
      const elements = (track.elements as any[]).map((e) =>
        e.id === elementId ? { ...e, masks: masks.filter((m) => m?.id !== maskId) } : e,
      );
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "mask.toggle_inverted": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const maskId = str(op.maskId, "maskId");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isMaskableElement(element)) bad("マスクは動画・画像・グラフィック要素にのみ設定できます。");
      const masks = (element.masks ?? []) as any[];
      if (!masks.some((m) => m?.id === maskId)) notFound("マスクが見つかりません。");
      const toggled = masks.map((m) =>
        m?.id !== maskId ? m : { ...m, params: { ...(m.params ?? {}), inverted: !(m.params?.inverted ?? false) } },
      );
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, masks: toggled } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "mask.insert_freeform_point": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const maskId = str(op.maskId, "maskId");
      const segmentIndex = num(op.segmentIndex, "segmentIndex");
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0) bad("segmentIndex が不正です。");
      const cp = op.canvasPoint as { x?: unknown; y?: unknown };
      const canvasPoint = { x: num(cp?.x, "canvasPoint.x"), y: num(cp?.y, "canvasPoint.y") };
      const b = op.bounds as Record<string, unknown>;
      const bounds = {
        cx: num(b?.cx, "bounds.cx"),
        cy: num(b?.cy, "bounds.cy"),
        width: num(b?.width, "bounds.width"),
        height: num(b?.height, "bounds.height"),
        rotation: num(b?.rotation, "bounds.rotation"),
      } as ElementBounds;
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isMaskableElement(element)) bad("マスクは動画・画像・グラフィック要素にのみ設定できます。");
      const masks = (element.masks ?? []) as any[];
      const target = masks.find((m) => m?.id === maskId);
      if (!target) notFound("マスクが見つかりません。");
      if (target.type !== "freeform") bad("フリーフォームマスクではありません。");
      const result = insertPointOnFreeformSegment({ params: target.params, segmentIndex, canvasPoint, bounds });
      if (!result) bad("その位置にはポイントを挿入できません。");
      const next = masks.map((m) => (m?.id !== maskId ? m : { ...m, params: result.params }));
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, masks: next } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    case "mask.delete_freeform_points": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const maskId = str(op.maskId, "maskId");
      const pointIds = (Array.isArray(op.pointIds) ? op.pointIds : []).map((p) => str(p, "pointIds"));
      if (!pointIds.length) bad("pointIds が不正です。");
      const { track, element } = findElement(scene, trackId, elementId);
      if (!isMaskableElement(element)) bad("マスクは動画・画像・グラフィック要素にのみ設定できます。");
      const masks = (element.masks ?? []) as any[];
      const target = masks.find((m) => m?.id === maskId);
      if (!target) notFound("マスクが見つかりません。");
      if (target.type !== "freeform") bad("フリーフォームマスクではありません。");
      const points = target.params?.path as any[];
      const nextPoints = removeFreeformPathPoints({ points, pointIds });
      if (nextPoints.length === points.length) notFound("ポイントが見つかりません。");
      const next = masks.map((m) =>
        m?.id !== maskId
          ? m
          : {
              ...m,
              params: {
                ...m.params,
                path: nextPoints,
                closed: getFreeformPathClosedStateAfterPointRemoval({
                  wasClosed: m.params?.closed ?? false,
                  remainingPointCount: nextPoints.length,
                }),
              },
            },
      );
      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? { ...e, masks: next } : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    // --- source audio separation (mirrors ToggleSourceAudioSeparationCommand) ---
    case "clip.toggle_source_audio_separation": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const allTracks: TimelineTrack[] = [scene.tracks.main, ...scene.tracks.overlay, ...(scene.tracks.audio ?? [])];
      const sourceTrack = allTracks.find((t) => t.id === trackId);
      if (!sourceTrack) notFound("トラックが見つかりません。");
      const sourceElement = (sourceTrack.elements as any[]).find((e) => e.id === elementId);
      if (!sourceElement || sourceElement.type !== "video") bad("ソース音声の分離は動画要素にのみ適用できます。");
      const setEnabledOn = (tracksIn: SceneTracks, enabled: boolean): SceneTracks => ({
        ...tracksIn,
        main:
          tracksIn.main.id === trackId
            ? {
                ...tracksIn.main,
                elements: (tracksIn.main.elements as any[]).map((e) =>
                  e.id === elementId ? { ...e, isSourceAudioEnabled: enabled } : e,
                ) as never,
              }
            : tracksIn.main,
        overlay: tracksIn.overlay.map((t) =>
          t.id === trackId
            ? {
                ...t,
                elements: (t.elements as any[]).map((e) =>
                  e.id === elementId ? { ...e, isSourceAudioEnabled: enabled } : e,
                ) as never,
              }
            : t,
        ),
        audio: (tracksIn.audio ?? []).map((t) =>
          t.id === trackId
            ? {
                ...t,
                elements: (t.elements as any[]).map((e) =>
                  e.id === elementId ? { ...e, isSourceAudioEnabled: enabled } : e,
                ) as never,
              }
            : t,
        ),
      });
      if (isSourceAudioSeparated({ element: sourceElement })) {
        // Already separated: re-enable the source audio on the video element.
        return withScene(doc, { ...scene, tracks: setEnabledOn(scene.tracks, true) });
      }

      const mediaRef = ((doc as { mediaAssets?: Array<{ id?: string; hasAudio?: boolean }> }).mediaAssets ?? []).find(
        (m) => m?.id === sourceElement.mediaId,
      );
      if (!canExtractSourceAudio(sourceElement, mediaRef)) bad("この動画からはソース音声を分離できません。");
      if (!(sourceElement.duration > 0)) bad("要素の長さが不正です。");
      const separatedAudioElement = { ...buildSeparatedAudioElement({ sourceElement }), id: newId() };
      const placementResult = resolveTrackPlacement({
        tracks: scene.tracks,
        trackType: "audio",
        timeSpans: [{ startTime: separatedAudioElement.startTime, duration: separatedAudioElement.duration }],
        strategy: { type: "firstAvailable" },
      });
      if (!placementResult) bad("分離先のオーディオトラックを配置できません。");
      const appliedPlacement = applyPlacement({
        tracks: scene.tracks,
        placementResult,
        elements: [separatedAudioElement as never],
      });
      if (!appliedPlacement) bad("分離先のオーディオトラックを配置できません。");
      return withScene(doc, { ...scene, tracks: setEnabledOn(appliedPlacement.updatedTracks, false) });
    }
    // --- subtitle import (mirrors ImportSubtitlesCommand: parse -> new text
    // track at overlay top -> one text element per cue, atomic) ---
    case "subtitle.import": {
      const content = str(op.content, "content");
      const format = op.format === "ass" ? "ass" : "srt";
      const { captions: cues } = parseSubtitleFile({ fileName: `captions.${format}`, input: content });
      if (!cues.length) bad("字幕キューを読み取れませんでした。");
      const cs = (doc.settings as { canvasSize?: { width?: unknown; height?: unknown } } | undefined)?.canvasSize;
      const canvasSize = {
        width: typeof cs?.width === "number" && cs.width > 0 ? cs.width : 1920,
        height: typeof cs?.height === "number" && cs.height > 0 ? cs.height : 1080,
      };
      const track = {
        id: newId(),
        name: "text",
        type: "text",
        hidden: false,
        elements: cues.map((caption, index) => ({
          ...buildSubtitleTextElement({ index, caption, canvasSize }),
          id: newId(),
        })),
      };
      return withScene(doc, {
        ...scene,
        tracks: { ...scene.tracks, overlay: [track as never, ...scene.tracks.overlay] },
      });
    }
    // --- paste (mirrors PasteCommand: group by source track, rebase to
    // paste time, place aboveSource, enforce the main-track start floor) ---
    case "timeline.paste": {
      const rawTime = num(op.time, "time");
      if (!Number.isInteger(rawTime)) bad("ペースト時刻は整数のMediaTimeで指定してください。");
      const items = Array.isArray(op.clipboardItems)
        ? (op.clipboardItems as Array<{ trackId?: unknown; trackType?: unknown; element?: unknown }>)
        : [];
      if (!items.length) bad("clipboardItems が不正です。");
      const parsed = items.map((item, i) => {
        const el = (item.element ?? {}) as Record<string, unknown>;
        const startTime = num(el.startTime, `clipboardItems[${i}].element.startTime`);
        const duration = num(el.duration, `clipboardItems[${i}].element.duration`);
        if (!Number.isInteger(startTime) || !Number.isInteger(duration) || duration <= 0)
          bad(`clipboardItems[${i}].element の時間が不正です。`);
        return {
          trackId: str(item.trackId, `clipboardItems[${i}].trackId`),
          trackType: str(item.trackType, `clipboardItems[${i}].trackType`),
          element: el,
        };
      });
      const minStart = parsed.reduce(
        (m, it) => Math.min(m, it.element.startTime as number),
        parsed[0].element.startTime as number,
      );
      const byTrack = new Map<string, typeof parsed>();
      for (const it of parsed) {
        const list = byTrack.get(it.trackId) ?? [];
        list.push(it);
        byTrack.set(it.trackId, list);
      }

      let updatedTracks: SceneTracks = scene.tracks;
      for (const [trackId, group] of byTrack) {
        // Rebase: preserve in-group offsets from the earliest copied start.
        const elementsToAdd: Array<Record<string, unknown> & { startTime: number; duration: number }> = group.map(
          (it) => {
            const relativeOffset = (it.element.startTime as number) - minStart;
            return {
              ...it.element,
              id: newId(),
              startTime: Math.max(0, rawTime + relativeOffset),
              duration: it.element.duration as number,
              animations: cloneAnimations({
                animations: it.element.animations as never,
                shouldRegenerateKeyframeIds: true,
              }),
            };
          },
        );
        if (!elementsToAdd.length) continue;
        const sourceTrackIndex = [
          ...updatedTracks.overlay,
          updatedTracks.main,
          ...(updatedTracks.audio ?? []),
        ].findIndex((t) => t.id === trackId);
        const placementResult = resolveTrackPlacement({
          tracks: updatedTracks,
          trackType: group[0].trackType as never,
          timeSpans: elementsToAdd.map((e) => ({
            startTime: e.startTime as MediaTime,
            duration: e.duration as MediaTime,
          })),
          strategy: { type: "aboveSource", sourceTrackIndex },
        });
        if (!placementResult) continue;
        let elementsForPlacement = elementsToAdd;
        if (placementResult.kind === "existingTrack") {
          const targetTrack =
            placementResult.trackIndex < updatedTracks.overlay.length
              ? updatedTracks.overlay[placementResult.trackIndex]
              : placementResult.trackIndex === updatedTracks.overlay.length
                ? updatedTracks.main
                : (updatedTracks.audio ?? [])[placementResult.trackIndex - updatedTracks.overlay.length - 1];
          if (targetTrack?.id === updatedTracks.main.id) {
            const earliest = elementsToAdd.reduce((a, e) =>
              (e.startTime as number) < (a.startTime as number) ? e : a,
            );
            const adjustedEarliestStartTime = enforceMainTrackStart({
              tracks: updatedTracks,
              targetTrackId: targetTrack.id,
              requestedStartTime: earliest.startTime as MediaTime,
            });
            const delta = (adjustedEarliestStartTime as number) - (earliest.startTime as number);
            if (delta !== 0) {
              elementsForPlacement = elementsToAdd.map((e) => ({
                ...e,
                startTime: Math.max(0, (e.startTime as number) + delta),
              }));
            }
          }
        }

        const applied = applyPlacement({
          tracks: updatedTracks,
          placementResult,
          elements: elementsForPlacement as never,
        });
        if (!applied) continue;
        updatedTracks = applied.updatedTracks;
      }

      return withScene(doc, { ...scene, tracks: updatedTracks });
    }
    // --- paste keyframes (mirrors PasteKeyframesCommand) ---
    case "timeline.paste_keyframes": {
      const trackId = str(op.trackId, "trackId");
      const elementId = str(op.elementId, "elementId");
      const rawTime = num(op.time, "time");
      if (!Number.isInteger(rawTime)) bad("ペースト時刻は整数のMediaTimeで指定してください。");
      const items = Array.isArray(op.clipboardItems) ? (op.clipboardItems as Array<Record<string, unknown>>) : [];
      if (!items.length) bad("clipboardItems が不正です。");
      const { track, element } = findElement(scene, trackId, elementId);
      let nextElement = element;
      for (const item of items) {
        const propertyPath = str(item.propertyPath, "propertyPath") as AnimationPath;
        const timeOffset = num(item.timeOffset, "timeOffset");
        if (!Number.isInteger(timeOffset)) bad("timeOffset は整数のMediaTimeで指定してください。");
        const target = resolveAnimationTarget({ element: nextElement, path: propertyPath });
        if (!target) continue;
        const keyframeTime = mediaTime({
          ticks: Math.max(
            0,
            Math.min(rawTime + timeOffset, typeof nextElement.duration === "number" ? nextElement.duration : 0),
          ),
        });
        const nextAnimations = upsertPathKeyframe({
          animations: nextElement.animations,
          propertyPath,
          time: keyframeTime,
          value: item.value as ParamValue,
          interpolation: item.interpolation as AnimationInterpolation | undefined,
          keyframeId: newId(),
          channelLayout: target.channelLayout,
          coerceValue: target.coerceValue,
        });
        const pastedKeyframe = getKeyframeAtTime({ animations: nextAnimations, propertyPath, time: keyframeTime });
        let patchedAnimations = nextAnimations;
        const curvePatches = Array.isArray(item.curvePatches)
          ? (item.curvePatches as Array<Record<string, unknown>>)
          : [];
        if (pastedKeyframe) {
          for (const cp of curvePatches) {
            const nextPatched = updateScalarKeyframeCurve({
              animations: patchedAnimations,
              propertyPath,
              componentKey: str(cp.componentKey, "curvePatches.componentKey"),
              keyframeId: pastedKeyframe.id,
              patch: (cp.patch ?? {}) as ScalarCurveKeyframePatch,
            });
            patchedAnimations = nextPatched ?? patchedAnimations;
          }
        }

        nextElement = { ...nextElement, animations: patchedAnimations };
      }

      const elements = (track.elements as any[]).map((e) => (e.id === elementId ? nextElement : e));
      return withScene(doc, withTrack(scene, { ...track, elements: elements as never }));
    }
    default:
      throw new DocumentOpError("unsupported_op", `op ${op.op} はまだサーバー側で実装されていません。`);
  }
}

// Apply an op list atomically: any failure rejects the WHOLE list (the caller
// never saves a partial result, matching BatchCommand's all-or-nothing undo).
export function applyVideoEditOps(document: unknown, ops: unknown[]): unknown {
  if (!Array.isArray(ops) || ops.length === 0) bad("ops が不正です。");
  let doc = document as Doc;
  for (const raw of ops) {
    const op = raw as Op;
    if (!op || typeof op.op !== "string") bad("op が不正です。");
    if (!IMPLEMENTED.has(op.op)) {
      throw new DocumentOpError("unsupported_op", `op ${op.op} はまだサーバー側で実装されていません。`);
    }

    doc = applyOne(doc, op);
  }

  return doc;
}

export const DOCUMENT_OPS_IMPLEMENTED = [...IMPLEMENTED];
