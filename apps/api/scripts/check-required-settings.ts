// No network, no provider calls. Run from apps/api: npx tsx scripts/check-required-settings.ts
import assert from "node:assert/strict";
import { AUDITED_MODEL_CONTRACTS } from "../src/node-studio/audited-model-contracts.js";
import { buildCapabilityRequest, validateCapabilityContext, inferredCapabilityContext, capabilityConditionState } from "../src/node-studio/capability-evaluator.js";

// 1. the reported case: Seedream 5.0 Pro with aspect set but quality unset must not reach the provider
const pro = AUDITED_MODEL_CONTRACTS["seedream-5-pro-image-to-image"];
const ctx = (settings: Record<string, unknown>, mode = "text") => ({ mode, settings, roles: {}, prompt: "a red apple" }) as never;
assert.throws(() => buildCapabilityRequest(pro, ctx({ aspect_ratio: "9:16" })), /Quality is required/);
const sent = buildCapabilityRequest(pro, ctx({ aspect_ratio: "9:16", quality: "basic" }));
assert.equal(sent.input.quality, "basic"); assert.equal(sent.input.aspect_ratio, "9:16");

// 2. every required setting of every non-constraint contract, in every mode it applies to
let checked = 0;
for (const [id, c] of Object.entries(AUDITED_MODEL_CONTRACTS)) {
  if (c.execution === "constraints") continue;
  for (const mode of c.modes.map((m) => m.id)) {
    const empty = inferredCapabilityContext(c,{ mode, settings: {}, roles: {}, prompt: "p" });
    const reqs = c.settings.filter((s) => s.required && capabilityConditionState(s.when, empty) === "match");
    const missing = validateCapabilityContext(c, empty).filter((i) => i.keyword === "required" && i.path.startsWith("settings."));
    assert.deepEqual(missing.map((i) => i.missingProperty).sort(), reqs.map((s) => s.key).sort(), `${id}/${mode}`);
    const filled = Object.fromEntries(reqs.map((s) => [s.key, (s.schema as any)?.enum?.[0] ?? "x"]));
    assert.equal(validateCapabilityContext(c, { mode:empty.mode, settings: filled, roles: {}, prompt: "p" } as never).filter((i) => i.keyword === "required" && i.path.startsWith("settings.")).length, 0, `${id}/${mode} filled`);
    checked += reqs.length;
  }
}
console.log("required-setting checks passed; required settings checked:", checked);
console.log("contracts with required settings and no default:", Object.entries(AUDITED_MODEL_CONTRACTS).flatMap(([id, c]) => c.execution === "constraints" ? [] : c.settings.filter((s) => s.required).map((s) => `${id}.${s.key}`)).join(", "));
