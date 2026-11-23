// Quick check (no network, no paid calls): run with `npx tsx apps/api/scripts/check-capability-default-mode.ts`
import assert from "node:assert/strict";
import { AUDITED_MODEL_CONTRACTS } from "../src/node-studio/audited-model-contracts.js";
import { effectiveCapabilityMode } from "../src/node-studio/capability-evaluator.js";
import { bindCapabilityContext, validateBoundCapability } from "../src/node-studio/capability-binding.js";
import type { CapabilityContract } from "../src/node-studio/capability-contract.js";

const seedream = AUDITED_MODEL_CONTRACTS["seedream-5-pro-image-to-image"];
assert.ok(seedream && seedream.modes.length > 1 && seedream.defaultMode, "Seedream 5.0 Pro is multi-mode with a defaultMode");
const store = { asset: async () => undefined, result: async () => undefined } as never;
const base = { capabilityVersion: 2, capabilitySettings: {}, capabilityInputs: {} };

// 1. unset / unknown mode resolves to the declared default
assert.equal(effectiveCapabilityMode(seedream, ""), seedream.defaultMode);
assert.equal(effectiveCapabilityMode(seedream, undefined), seedream.defaultMode);
// 1b. a stale NON-EMPTY mode (no longer declared) is NOT defaulted: it stays invalid so dispatch rejects it
assert.equal(effectiveCapabilityMode(seedream, "nonsense"), "nonsense");
// 2. an explicit declared mode is preserved
for (const m of seedream.modes) assert.equal(effectiveCapabilityMode(seedream, m.id), m.id);
// 3. multi-mode with no default still rejects (never guesses)
const noDefault = { ...seedream, defaultMode: undefined } as CapabilityContract;
assert.equal(effectiveCapabilityMode(noDefault, ""), "");
// 4. saved node with capabilityMode "" now binds under the default (was: "Select a capability mode")
const ctx = await bindCapabilityContext(seedream, { ...base, capabilityMode: "" }, {}, "p", store);
assert.equal(ctx.mode, seedream.defaultMode);
// 5. routing-only stored mode is superseded by current inputs, without a data migration
const other = seedream.modes.find((m) => m.id !== seedream.defaultMode)!.id;
assert.equal((await bindCapabilityContext(seedream, { ...base, capabilityMode: other }, {}, "p", store)).mode, seedream.defaultMode);
assert.equal((await bindCapabilityContext(noDefault, { ...base, capabilityMode: "" }, {}, "p", store)).mode,"text");
// 6. a stale non-empty mode binds unchanged and then fails dispatch validation (never rerouted to the default)
const stale = await bindCapabilityContext(seedream, { ...base, capabilityMode: "removed-mode" }, {}, "p", store);
assert.equal(stale.mode, "removed-mode");
assert.throws(() => validateBoundCapability(seedream, stale, "p"));
console.log("capability default-mode checks passed (default:", seedream.defaultMode, "explicit:", other + ")");
