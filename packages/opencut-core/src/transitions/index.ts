import type { ParamValues } from "../params/index.js";
import type { MediaTime } from "../wasm/index.js";
import { transitionsRegistry } from "./registry.js";
import {
	IDENTITY_BLEND,
	type TransitionBlend,
	type TransitionRenderRef,
	type TransitionRole,
} from "./types.js";

export * from "./types.js";
export { transitionsRegistry } from "./registry.js";
export { registerDefaultTransitions } from "./definitions/index.js";

export const DEFAULT_TRANSITION_TYPE = "crossfade";

export type TransitionWindowCheck =
	| {
			expired: false;
			/** Clip time clamped into the element's real window (holds the
			 *  outgoing element's last frame through the transition). */
			effectiveClipTime: MediaTime;
			blend: { role: TransitionRole; progress: number } | null;
	  }
	| { expired: true };

/**
 * Resolves an element's clip-time window including its transition role.
 * - role "incoming": window unchanged; blend progress runs over [0, duration].
 * - role "outgoing": window extended by the transition duration; clip time
 *   clamps to the final tick so the last frame holds; progress runs over
 *   [duration, duration + transition.duration].
 */
export function resolveTransitionWindow({
	clipTime,
	duration,
	transition,
}: {
	clipTime: MediaTime;
	duration: MediaTime;
	transition?: TransitionRenderRef;
}): TransitionWindowCheck {
	if (!transition) {
		if (clipTime < 0 || clipTime >= duration) return { expired: true };
		return { expired: false, effectiveClipTime: clipTime, blend: null };
	}
	const tDuration = transition.duration;
	if (transition.role === "incoming") {
		if (clipTime < 0 || clipTime >= duration) return { expired: true };
		if (tDuration > 0 && clipTime < tDuration) {
			return {
				expired: false,
				effectiveClipTime: clipTime,
				blend: { role: "incoming", progress: clipTime / tDuration },
			};
		}
		return { expired: false, effectiveClipTime: clipTime, blend: null };
	}
	// outgoing: hold the tail frame across [duration, duration + tDuration]
	if (clipTime < 0 || clipTime >= duration + tDuration) {
		return { expired: true };
	}
	if (clipTime >= duration) {
		return {
			expired: false,
			effectiveClipTime: (duration - 1) as MediaTime,
			blend: {
				role: "outgoing",
				progress: tDuration > 0 ? (clipTime - duration) / tDuration : 1,
			},
		};
	}
	return { expired: false, effectiveClipTime: clipTime, blend: null };
}

/** Blend multipliers for one node at the given progress. */
export function transitionBlendAt({
	transition,
	role,
	progress,
}: {
	transition: TransitionRenderRef;
	role: TransitionRole;
	progress: number;
}): TransitionBlend {
	if (!transitionsRegistry.has(transition.type)) return IDENTITY_BLEND;
	const def = transitionsRegistry.get(transition.type);
	const t = Math.min(1, Math.max(0, progress));
	const pair = def.blend({ progress: t, params: transition.params });
	return pair[role] ?? IDENTITY_BLEND;
}

/** Applies blend multipliers to a resolved transform/opacity. Offsets are
 *  canvas fractions, converted with the render target size. */
export function applyTransitionBlend<T extends { opacity: number; transform: { scaleX: number; scaleY: number; position: { x: number; y: number } } }>({
	state,
	blend,
	canvasWidth,
	canvasHeight,
}: {
	state: T;
	blend: TransitionBlend;
	canvasWidth: number;
	canvasHeight: number;
}): T {
	return {
		...state,
		opacity: state.opacity * blend.opacityMul,
		transform: {
			...state.transform,
			scaleX: state.transform.scaleX * blend.scaleMul,
			scaleY: state.transform.scaleY * blend.scaleMul,
			position: {
				x: state.transform.position.x + blend.offsetX * canvasWidth,
				y: state.transform.position.y + blend.offsetY * canvasHeight,
			},
		},
	};
}

/** Validates that a transition can sit at the head of `element`: the
 *  previous visible element on the same track must end exactly at its start. */
export function findTransitionPredecessor<
	E extends { id: string; startTime: MediaTime; duration: MediaTime; hidden?: boolean },
>({
	elements,
	elementId,
}: {
	elements: E[];
	elementId: string;
}): E | null {
	const sorted = elements
		.filter((e) => !e.hidden)
		.slice()
		.sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
	const index = sorted.findIndex((e) => e.id === elementId);
	if (index <= 0) return null;
	const prev = sorted[index - 1];
	const current = sorted[index];
	return prev.startTime + prev.duration === current.startTime ? prev : null;
}
