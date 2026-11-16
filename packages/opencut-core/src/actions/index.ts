import { ACTIONS } from "./definitions.js";
import type { TActionWithOptionalArgs } from "./types.js";

export * from "./definitions.js";
export * from "./types.js";
export * from "./registry.js";

// Actions whose args are REQUIRED (TActionArgsMap entries without
// `| undefined`); everything else accepts undefined args.
const ACTIONS_WITH_REQUIRED_ARGS: ReadonlySet<string> = new Set([
	"remove-media-asset",
	"remove-media-assets",
]);

export function isActionWithOptionalArgs(
	action: string,
): action is TActionWithOptionalArgs {
	return action in ACTIONS && !ACTIONS_WITH_REQUIRED_ARGS.has(action);
}
