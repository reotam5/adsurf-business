import assert from 'node:assert/strict';
// Mock-only: the provider module's import chain constructs the db pool
// config, which requires DATABASE_URL to be present. A dummy value is set
// BEFORE any module loads; no connection is ever attempted and no
// credentials or provider calls are involved.
process.env.DATABASE_URL ??= 'postgres://mock:mock@127.0.0.1:1/mock';
const { chatModel, llmActiveTokenRates, llmRatesCurrent, CHAT_MODELS } = await import('../src/chat-models.js');
const { llmCreditsForUsage } = await import('../src/node-studio/providers/kie.js');
type ChatModelDef = import('../src/chat-models.js').ChatModelDef;

// Gemini 3.6 Flash promo boundary (2026-12-28 recheck). The owner page
// https://kie.ai/gemini-3-6-flash states: "Limited-Time Offer: 50% OFF until
// Dec 31, 2026 at 06:00 UTC (prices shown are discounted)." The promo card
// 45/225 gates at that instant, and the derived undiscounted card 90/450
// (50% off -> full owner price, which is also 60% of the same page's
// $0.75/$3.75 official rate) takes over at the same instant, so Flash never
// gates out and never settles from a stale rate. Mock-only: no provider
// calls, no credentials.
const flash = chatModel('gemini-3-6-flash');
assert(flash, 'flash registry entry exists');
assert(flash.settlement.kind === 'token-rates');
assert.equal(flash.settlement.inputPer1M, 45);
assert.equal(flash.settlement.outputPer1M, 225);
assert.equal(flash.settlement.cachedField, 'unbilled');
assert.equal(flash.settlement.ratesValidUntil, '2026-12-31T06:00:00Z');
assert.deepEqual(flash.settlement.postPromoRates, {
  inputPer1M: 90,
  outputPer1M: 450,
  validFrom: '2026-12-31T06:00:00Z',
});

const promoEnd = new Date('2026-12-31T05:59:59Z');
const postStart = new Date('2026-12-31T06:00:00Z');
assert(llmRatesCurrent(flash, promoEnd), 'flash promo card active until the boundary');
assert(llmRatesCurrent(flash, postStart), 'flash stays executable on the post-promo card');
let rates = llmActiveTokenRates(flash, promoEnd);
assert(rates && rates.inputPer1M === 45 && rates.outputPer1M === 225, 'promo card selected before the boundary');
rates = llmActiveTokenRates(flash, postStart);
assert(rates && rates.inputPer1M === 90 && rates.outputPer1M === 450, 'post-promo card selected at the boundary');
rates = llmActiveTokenRates(flash, new Date('2028-01-01T00:00:00Z'));
assert(rates && rates.inputPer1M === 90 && rates.outputPer1M === 450, 'post-promo card has no end of its own');

// Derived charges switch cards at the boundary: 1M input + 1M output tokens.
const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 };
assert.equal(llmCreditsForUsage('gemini-3-6-flash', usage, promoEnd), 270, 'promo derivation 45+225');
assert.equal(llmCreditsForUsage('gemini-3-6-flash', usage, postStart), 540, 'post-promo derivation 90+450');

// Gemini 4 Argon gate removed (user decision 2026-12-28, relayed by main).
// Kie is the seller we buy from: its page still lists 160/800 credits
// ($0.80/$4.00) a month after the stated end and publishes no post-promo
// price, so that card stands with no validity window and no derived
// increase. Google's own list price moving to $4.00/$20.00 is not a cost
// change to us.
const argon = chatModel('gemini-4-argon');
assert(argon && argon.settlement.kind === 'token-rates');
assert.equal(argon.settlement.inputPer1M, 160);
assert.equal(argon.settlement.outputPer1M, 800);
assert.equal(argon.settlement.ratesValidUntil, undefined, 'argon carries no promo gate any more');
assert.equal(argon.settlement.postPromoRates, undefined, 'argon ships no derived post-promo card');
assert(llmRatesCurrent(argon, new Date('2026-12-01T08:00:00Z')), 'argon executable after the old gate instant');
assert(llmRatesCurrent(argon, new Date('2028-01-01T00:00:00Z')), 'argon executable with no end date');
assert.equal(llmCreditsForUsage('gemini-4-argon', usage, new Date('2027-06-01T00:00:00Z')), 960, 'argon derivation stays 160+800');

// Gemini 3.8 Flash untouched: same 45/225 card, no owner-stated expiry.
const flash38 = chatModel('gemini-3-8-flash');
assert(flash38 && flash38.settlement.kind === 'token-rates');
assert.equal(flash38.settlement.ratesValidUntil, undefined);
assert.equal(flash38.settlement.postPromoRates, undefined);
assert.equal(llmCreditsForUsage('gemini-3-8-flash', usage, postStart), 270, '3.8 Flash derivation unchanged');

// No other registry model gained or lost a promo window or a post-promo card.
const gated = CHAT_MODELS.filter((m) => m.settlement.kind === 'token-rates' && m.settlement.ratesValidUntil).map(
  (m) => m.id,
);
assert.deepEqual(gated, ['gemini-3-6-flash'], 'only flash carries a promo window');
const withPost = CHAT_MODELS.filter(
  (m) => m.settlement.kind === 'token-rates' && m.settlement.postPromoRates,
).map((m) => m.id);
assert.deepEqual(withPost, ['gemini-3-6-flash'], 'only flash carries a post-promo card');

// Fail-closed metadata: a malformed post-promo validFrom disables the model
// even inside the promo window, and an ended window with no replacement
// card still refuses.
const broken: ChatModelDef = {
  ...flash,
  settlement: {
    kind: 'token-rates',
    inputPer1M: 45,
    outputPer1M: 225,
    cachedField: 'unbilled',
    ratesValidUntil: '2026-12-31T06:00:00Z',
    postPromoRates: { inputPer1M: 90, outputPer1M: 450, validFrom: 'not-a-date' },
  },
};
assert.equal(llmActiveTokenRates(broken, new Date('2026-12-28T00:00:00Z')), null, 'malformed validFrom fails closed');
assert(!llmRatesCurrent(broken, new Date('2026-12-28T00:00:00Z')));
const expired: ChatModelDef = {
  ...flash,
  settlement: { kind: 'token-rates', inputPer1M: 45, outputPer1M: 225, cachedField: 'unbilled', ratesValidUntil: '2026-12-31T06:00:00Z' },
};
assert(!llmRatesCurrent(expired, postStart), 'ended window without a replacement card still gates out');

console.log(
  'PASS: flash promo 45/225 until 2026-12-31T06:00:00Z then 90/450; argon 160/800 ungated; 3.8 Flash unchanged; only flash carries a window/card; malformed metadata fails closed',
);
