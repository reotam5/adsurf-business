// No network. Run from apps/api: npx tsx scripts/check-envelope-error-detail.ts
import assert from "node:assert/strict";
import { assertCapabilityEnvelope, CapabilityEnvelopeError } from "../src/node-studio/capability-envelope.js";
const route = { method: "POST", path: "/api/v1/jobs/createTask", body: "model-input" } as never;
const body = { model: "seedream/5-pro-image-to-image", input: {} };
const run = (status: number, raw: unknown) => { try { assertCapabilityEnvelope(route, body, status, raw); } catch (e) { return e as CapabilityEnvelopeError; } throw new Error("expected throw"); };
let e = run(200, { code: 402, msg: "Insufficient credits" });
assert.equal(e.disposition, "refused"); assert.match(e.message, /not qualified for acceptance \(provider code 402: Insufficient credits\)/);
e = run(200, { code: 422, msg: "x".repeat(500) }); assert.ok(e.message.length < 300);
e = run(200, { code: 505 }); assert.equal(e.disposition, "unconfirmed");
e = run(422, { code: 422 }); assert.match(e.message, /provider code 422\)$/);
assert.doesNotThrow(() => assertCapabilityEnvelope(route, body, 200, { code: 200, data: { taskId: "t" } }));
console.log("envelope error detail checks passed");
