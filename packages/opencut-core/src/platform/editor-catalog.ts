// Shared data-only editor catalog. No renderer, GPU, DOM or WASM initialization.
// Both the normal editor and MCP use these same registered definitions.
import { OP_IDS } from "./op-ids.js";
import { registerDefaultEffects } from "../effects/definitions/index.js";
import { effectsRegistry } from "../effects/registry.js";
import { registerDefaultFilters } from "../filters/definitions/index.js";
import { filtersRegistry } from "../filters/registry.js";
import { registerDefaultTransitions } from "../transitions/definitions/index.js";
import { transitionsRegistry } from "../transitions/registry.js";
import type { ParamDefinition } from "../params/index.js";

type Definition = { type: string; name: string; keywords: string[]; params: ParamDefinition[] };
// Whitelist serializable control metadata. Channel layouts carry functions and
// are deliberately not part of this API, even if a future definition adds one.
function describe(definition: Definition) {
 return { type: definition.type, name: definition.name, keywords: [...definition.keywords], params: definition.params.map((p) => ({
   key: p.key, label: p.label, type: p.type, default: p.default,
   keyframable: p.keyframable !== false,
   ...(p.type === "number" ? { min: p.min, max: p.max, step: p.step, unit: p.unit, displayMultiplier: p.displayMultiplier } : {}),
   ...(p.type === "select" ? { options: p.options.map((o) => ({ value: o.value, label: o.label })) } : {}),
   ...(p.dependencies ? { dependencies: p.dependencies.map((d) => ({ ...d })) } : {}),
 })) };
}
export function getVideoEditorCatalog() {
 registerDefaultEffects(); registerDefaultFilters(); registerDefaultTransitions();
 return { ops: [...OP_IDS], effects: effectsRegistry.getAll().map(describe), filters: filtersRegistry.getAll().map(describe), transitions: transitionsRegistry.getAll().map(describe) };
}
