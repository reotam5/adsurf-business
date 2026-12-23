// op-schemas.ts - shared payload validation for the 48-op vocabulary.
//
// ONE module used by BOTH the server (app/video-edit.ts edit_video_edit
// envelope) and any host-side op producer (MCP clients see the same rules in
// tool descriptions). Schemas are strict for the implemented tranche; the
// remaining registered ops are accepted at the envelope level and rejected by
// the reducer with unsupported_op until their tranche lands - an explicit
// error, never a silent pass.
//
// zod is already a dependency of both the fork and the AdSurf API.
import { z } from "zod";
import { OP_IDS } from "./op-ids.js";

export const VIDEO_EDIT_OPS: ReadonlySet<string> = new Set(OP_IDS);

const id = z.string().min(1).max(128);
const time = z.number().finite().nonnegative();
const params = z.record(z.string(), z.unknown());

// Native media-clip element fields (platform/clip-element.ts is the shared
// builder; this schema accepts exactly the fields that builder and the
// fork's element-utils builders emit - isSourceAudioEnabled for video,
// sourceType/sourceUrl for audio - so compact, UI and MCP payloads do not
// drift).
const elementShape = z
  .object({
    id: id.optional(),
    type: z.string().max(32),
    name: z.string().max(500).optional(),
    startTime: time,
    duration: time.positive(),
    trimStart: time.optional(),
    trimEnd: time.optional(),
    sourceDuration: time.optional(),
    params: params.optional(),
    mediaId: id.optional(),
    definitionId: id.optional(),
    hidden: z.boolean().optional(),
    isSourceAudioEnabled: z.boolean().optional(),
    sourceType: z.enum(["upload", "library"]).optional(),
    sourceUrl: z.string().max(2048).optional(),
  })
  .strict()
  .superRefine((element, ctx) => {
    if (element.type === "graphic" ? !element.definitionId : element.definitionId !== undefined)
      ctx.addIssue({
        code: "custom",
        message: "definitionId is required only for graphic elements",
        path: ["definitionId"],
      });
  });

const ref = { trackId: id, elementId: id } as const;

const PAYLOAD_SCHEMAS: Record<string, z.ZodTypeAny> = {
  "keyframe.upsert": z
    .object({
      op: z.literal("keyframe.upsert"),
      ...ref,
      propertyPath: z.string().min(1).max(256),
      time: time.int(),
      value: z.unknown(),
      interpolation: z.string().max(64).optional(),
      keyframeId: id.optional(),
    })
    .strict(),
  "keyframe.remove": z
    .object({
      op: z.literal("keyframe.remove"),
      ...ref,
      propertyPath: z.string().min(1).max(256),
      keyframeId: id,
      valueAtPlayhead: z.unknown().nullable().optional(),
    })
    .strict(),
  "keyframe.retime": z
    .object({
      op: z.literal("keyframe.retime"),
      ...ref,
      propertyPath: z.string().min(1).max(256),
      keyframeId: id,
      nextTime: time.int(),
    })
    .strict(),
  "keyframe.update_curve": z
    .object({
      op: z.literal("keyframe.update_curve"),
      ...ref,
      propertyPath: z.string().min(1).max(256),
      componentKey: z.string().min(1).max(128),
      keyframeId: id,
      patch: params,
    })
    .strict(),
  "keyframe.upsert_effect_param": z
    .object({
      op: z.literal("keyframe.upsert_effect_param"),
      ...ref,
      effectId: id,
      paramKey: z.string().min(1).max(128),
      time: time.int(),
      value: z.unknown(),
      interpolation: z.string().max(64).optional(),
      keyframeId: id.optional(),
    })
    .strict(),
  "keyframe.remove_effect_param": z
    .object({
      op: z.literal("keyframe.remove_effect_param"),
      ...ref,
      effectId: id,
      paramKey: z.string().min(1).max(128),
      keyframeId: id,
    })
    .strict(),
  "mask.add": z
    .object({
      op: z.literal("mask.add"),
      ...ref,
      maskType: z.enum([
        "split",
        "cinematic-bars",
        "rectangle",
        "ellipse",
        "heart",
        "diamond",
        "star",
        "text",
        "freeform",
      ]),
      elementSize: z.object({ width: z.number().finite().positive(), height: z.number().finite().positive() }).strict(),
      maskId: id.optional(),
      params: params.optional(),
    })
    .strict(),
  "mask.update_params": z.object({ op: z.literal("mask.update_params"), ...ref, maskId: id, patch: params }).strict(),
  "mask.remove": z.object({ op: z.literal("mask.remove"), ...ref, maskId: id }).strict(),
  "mask.toggle_inverted": z.object({ op: z.literal("mask.toggle_inverted"), ...ref, maskId: id }).strict(),
  "mask.insert_freeform_point": z
    .object({
      op: z.literal("mask.insert_freeform_point"),
      ...ref,
      maskId: id,
      segmentIndex: z.number().int().nonnegative(),
      canvasPoint: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
      bounds: z
        .object({
          cx: z.number().finite(),
          cy: z.number().finite(),
          width: z.number().finite(),
          height: z.number().finite(),
          rotation: z.number().finite(),
        })
        .strict(),
    })
    .strict(),
  "mask.delete_freeform_points": z
    .object({ op: z.literal("mask.delete_freeform_points"), ...ref, maskId: id, pointIds: z.array(id).min(1).max(512) })
    .strict(),
  "clip.toggle_source_audio_separation": z
    .object({ op: z.literal("clip.toggle_source_audio_separation"), ...ref })
    .strict(),
  "subtitle.import": z
    .object({
      op: z.literal("subtitle.import"),
      content: z.string().min(1).max(2_000_000),
      format: z.enum(["srt", "ass"]).optional(),
    })
    .strict(),
  "timeline.paste": z
    .object({
      op: z.literal("timeline.paste"),
      time: time.int(),
      clipboardItems: z
        .array(
          z.object({ trackId: id, trackType: z.string().max(32), element: z.record(z.string(), z.unknown()) }).strict(),
        )
        .min(1)
        .max(512),
    })
    .strict(),
  "timeline.paste_keyframes": z
    .object({
      op: z.literal("timeline.paste_keyframes"),
      ...ref,
      time: time.int(),
      clipboardItems: z
        .array(
          z
            .object({
              propertyPath: z.string().min(1).max(256),
              timeOffset: z.number().int(),
              value: z.unknown(),
              interpolation: z.string().max(64),
              curvePatches: z
                .array(z.object({ componentKey: z.string().min(1).max(128), patch: params }).strict())
                .max(64),
            })
            .strict(),
        )
        .min(1)
        .max(1024),
    })
    .strict(),
  "clip.insert": z.object({ op: z.literal("clip.insert"), trackId: id, element: elementShape }).strict(),
  "clip.move": z.object({ op: z.literal("clip.move"), ...ref, startTime: time, toTrackId: id.optional() }).strict(),
  "clip.split": z.object({ op: z.literal("clip.split"), ...ref, at: time.positive(), newId: id.optional() }).strict(),
  "clip.delete": z.object({ op: z.literal("clip.delete"), ...ref }).strict(),
  "clip.duplicate": z.object({ op: z.literal("clip.duplicate"), ...ref, newId: id.optional() }).strict(),
  "clip.update": z
    .object({
      op: z.literal("clip.update"),
      ...ref,
      patch: z
        .object({
          name: z.string().max(500).optional(),
          startTime: time.optional(),
          duration: time.positive().optional(),
          trimStart: time.optional(),
          trimEnd: time.optional(),
          hidden: z.boolean().optional(),
          muted: z.boolean().optional(),
          params: params.optional(),
          retime: z
            .object({ rate: z.number().finite().positive().max(100), maintainPitch: z.boolean().optional() })
            .strict()
            .optional(),
          isSourceAudioEnabled: z.boolean().optional(),
          sourceDuration: time.optional(),
        })
        .strict(),
    })
    .strict(),
  "track.add": z
    .object({
      op: z.literal("track.add"),
      type: z.enum(["video", "text", "audio", "graphic", "effect"]),
      name: z.string().max(200).optional(),
      id: id.optional(),
    })
    .strict(),
  "track.remove": z.object({ op: z.literal("track.remove"), trackId: id }).strict(),
  "track.toggle_mute": z.object({ op: z.literal("track.toggle_mute"), trackId: id }).strict(),
  "track.toggle_visibility": z.object({ op: z.literal("track.toggle_visibility"), trackId: id }).strict(),
  "transition.add": z
    .object({
      op: z.literal("transition.add"),
      ...ref,
      type: z.string().max(64),
      duration: time.positive(),
      params: params.optional(),
      id: id.optional(),
    })
    .strict(),
  "transition.update": z
    .object({
      op: z.literal("transition.update"),
      ...ref,
      patch: z
        .object({
          type: z.string().min(1).max(64).optional(),
          duration: time.positive().optional(),
          params: params.optional(),
        })
        .strict(),
    })
    .strict(),
  "transition.remove": z.object({ op: z.literal("transition.remove"), ...ref }).strict(),
  "filter.add": z
    .object({
      op: z.literal("filter.add"),
      ...ref,
      type: z.string().max(64),
      params: params.optional(),
      enabled: z.boolean().optional(),
      filterId: id.optional(),
    })
    .strict(),
  "filter.update_params": z
    .object({ op: z.literal("filter.update_params"), ...ref, filterId: id, params: params })
    .strict(),
  "filter.toggle": z.object({ op: z.literal("filter.toggle"), ...ref, filterId: id }).strict(),
  "filter.remove": z.object({ op: z.literal("filter.remove"), ...ref, filterId: id }).strict(),
  "filter.reorder": z
    .object({ op: z.literal("filter.reorder"), ...ref, filterId: id, newIndex: z.number().int().nonnegative().max(31) })
    .strict(),
  "text.add": z
    .object({
      op: z.literal("text.add"),
      trackId: id.optional(),
      content: z.string().max(10_000),
      startTime: time,
      duration: time.positive(),
      params: params.optional(),
      id: id.optional(),
    })
    .strict(),
  // wasm-free tranche 2
  "effect.add": z
    .object({
      op: z.literal("effect.add"),
      ...ref,
      type: z.string().max(64),
      params: params.optional(),
      enabled: z.boolean().optional(),
      effectId: id.optional(),
    })
    .strict(),
  "effect.update_params": z.object({ op: z.literal("effect.update_params"), ...ref, effectId: id, params }).strict(),
  "effect.remove": z.object({ op: z.literal("effect.remove"), ...ref, effectId: id }).strict(),
  "effect.reorder": z
    .object({ op: z.literal("effect.reorder"), ...ref, effectId: id, newIndex: z.number().int().nonnegative().max(63) })
    .strict(),
  "effect.toggle": z.object({ op: z.literal("effect.toggle"), ...ref, effectId: id }).strict(),
  "scene.create": z
    .object({
      op: z.literal("scene.create"),
      name: z.string().min(1).max(200),
      isMain: z.boolean().optional(),
      id: id.optional(),
    })
    .strict(),
  "scene.delete": z.object({ op: z.literal("scene.delete"), sceneId: id }).strict(),
  "scene.rename": z.object({ op: z.literal("scene.rename"), sceneId: id, name: z.string().min(1).max(200) }).strict(),
  "scene.toggle_bookmark": z.object({ op: z.literal("scene.toggle_bookmark"), sceneId: id.optional(), time }).strict(),
  "scene.remove_bookmark": z.object({ op: z.literal("scene.remove_bookmark"), sceneId: id.optional(), time }).strict(),
  "scene.update_bookmark": z
    .object({
      op: z.literal("scene.update_bookmark"),
      sceneId: id.optional(),
      time,
      note: z.string().max(500).optional(),
      color: z.string().max(32).optional(),
      duration: time.optional(),
    })
    .strict(),
  "scene.move_bookmark": z
    .object({ op: z.literal("scene.move_bookmark"), sceneId: id.optional(), fromTime: time, toTime: time })
    .strict(),
  "project.update_settings": z
    .object({
      op: z.literal("project.update_settings"),
      settings: z
        .object({
          fps: z
            .union([
              z.number().int().positive().max(240),
              z
                .object({
                  numerator: z.number().int().positive().max(1_000_000),
                  denominator: z.number().int().positive().max(1_000_000),
                })
                .strict(),
            ])
            .optional(),
          canvasSize: z
            .object({ width: z.number().finite().positive(), height: z.number().finite().positive() })
            .strict()
            .optional(),
          background: z.unknown().optional(),
        })
        .strict(),
    })
    .strict(),
  "media.add_asset": z
    .object({
      op: z.literal("media.add_asset"),
      assetId: z.string().uuid(),
      kind: z.enum(["video", "image", "audio"]).optional(),
      name: z.string().max(500).optional(),
      id: id.optional(),
      autoAppend: z.literal(true).optional(),
    })
    .strict(),
  "media.remove_asset": z.object({ op: z.literal("media.remove_asset"), id, cascade: z.boolean().optional() }).strict(),
  "subtitle.update_cue": z
    .object({
      op: z.literal("subtitle.update_cue"),
      ...ref,
      content: z.string().max(10_000).optional(),
      startTime: time.optional(),
      duration: time.positive().optional(),
    })
    .strict(),
};

// The implemented tranche (document-ops.ts) - payloads above are enforced for
// exactly these ops.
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

// Returns an error message, or null when the payload is acceptable. Unknown
// (unregistered) ops are the caller's unsupported_op path; registered but
// unimplemented ops pass here and fail explicitly at the reducer.
export function validateOpPayload(name: string, payload: Record<string, unknown>): string | null {
  if (!IMPLEMENTED.has(name)) return null;
  const schema = PAYLOAD_SCHEMAS[name];
  const result = schema.safeParse(payload);
  if (result.success) return null;
  const first = result.error.issues[0];
  return `${name}: ${first ? `${first.path.join(".")} ${first.message}` : "invalid payload"}`;
}
