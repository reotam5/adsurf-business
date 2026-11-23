// No network, no provider calls. Run from apps/api: DATABASE_URL=postgres://x:x@127.0.0.1:1/x npx tsx scripts/check-llm-ui-bank-key.ts
import assert from "node:assert/strict";
import { CHAT_MODELS, validateLlmParameters } from "../src/chat-models.js";
const id = CHAT_MODELS.find((m) => /deepseek/i.test(m.id))!.id;
const bank = { modelConfigurations: { "seedream-5-pro-image-to-image": { capabilityVersion: 2, capabilityMode: "text" } } };
// saved node that was switched from another model carries the editor-only bank: must validate
assert.deepEqual(validateLlmParameters(id, bank), {});
assert.deepEqual(validateLlmParameters(id, { ...bank, thinking: true }), { thinking: true });
// genuinely unknown keys are still rejected
assert.throws(() => validateLlmParameters(id, { ...bank, bogusSetting: 1 }), /未対応の設定です: bogusSetting/);
assert.throws(() => validateLlmParameters(id, { bogusSetting: 1 }), /未対応の設定です: bogusSetting/);
console.log("LLM ui-bank-key checks passed for", id);
