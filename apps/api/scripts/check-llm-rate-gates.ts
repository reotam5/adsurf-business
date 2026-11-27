import assert from 'node:assert/strict';
// Mock-only: the provider module's import chain constructs the db pool
// config, which requires DATABASE_URL to be present. A dummy value is set
// BEFORE any module loads; no connection is ever attempted and no
// credentials or provider calls are involved.
process.env.DATABASE_URL ??= 'postgres://mock:mock@127.0.0.1:1/mock';
const { chatModel, llmActiveTokenRates, llmRatesCurrent } = await import('../src/chat-models.js');
const { llmCreditsForUsage } = await import('../src/node-studio/providers/kie.js');
type ChatModelDef = import('../src/chat-models.js').ChatModelDef;

// Gemini 4 Argon promo boundary (issue #89, 2026-11-27): the promo card
// gates at 2026-12-01T08:00:00Z (Google: "$2.00 through November 30, 2026.
// $4.00 starting December 1, 2026", Pacific-day boundary) and the
// owner-grounded post-promo card takes over at the same instant, so Argon
// never gates out and never settles from a stale rate. Mock-only: no
// provider calls, no credentials.
const argon = chatModel('gemini-4-argon');
assert(argon, 'argon registry entry exists');
assert(argon.settlement.kind === 'token-rates');

// Promo card values and the moved gate.
assert.equal(argon.settlement.inputPer1M, 160);
assert.equal(argon.settlement.outputPer1M, 800);
assert.equal(argon.settlement.ratesValidUntil, '2026-12-01T08:00:00Z');
assert.deepEqual(argon.settlement.postPromoRates, { inputPer1M: 320, outputPer1M: 1600, validFrom: '2026-12-01T08:00:00Z' });

// Active-card selection across the boundary.
const promoEnd = new Date('2026-12-01T07:59:59Z');
const postStart = new Date('2026-12-01T08:00:00Z');
assert(llmRatesCurrent(argon, new Date('2026-11-30T00:00:00Z')), 'promo rates stay valid through Nov 30 UTC (old gate removed)');
assert(llmRatesCurrent(argon, promoEnd), 'promo card active until the boundary');
assert(llmRatesCurrent(argon, postStart), 'post-promo card active from the boundary');
let rates = llmActiveTokenRates(argon, promoEnd);
assert(rates && rates.inputPer1M === 160 && rates.outputPer1M === 800, 'promo card selected before the boundary');
rates = llmActiveTokenRates(argon, postStart);
assert(rates && rates.inputPer1M === 320 && rates.outputPer1M === 1600, 'post-promo card selected at the boundary');
rates = llmActiveTokenRates(argon, new Date('2027-06-01T00:00:00Z'));
assert(rates && rates.inputPer1M === 320, 'post-promo card has no end of its own');

// Derived charges switch cards at the boundary: 1M input + 1M output tokens.
const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 };
assert.equal(llmCreditsForUsage('gemini-4-argon', usage, promoEnd), 960, 'promo derivation 160+800');
assert.equal(llmCreditsForUsage('gemini-4-argon', usage, postStart), 1920, 'post-promo derivation 320+1600');

// Gemini 3.6 Flash gate untouched: 2026-12-31T06:00:00Z, no replacement card.
const flash = chatModel('gemini-3-6-flash');
assert(flash && flash.settlement.kind === 'token-rates');
assert.equal(flash.settlement.ratesValidUntil, '2026-12-31T06:00:00Z');
assert.equal(flash.settlement.postPromoRates, undefined);
assert(llmRatesCurrent(flash, new Date('2026-12-31T05:59:59Z')), 'flash promo active before its gate');
assert(!llmRatesCurrent(flash, new Date('2026-12-31T06:00:00Z')), 'flash still gates out at its owner-stated instant');
assert.equal(llmCreditsForUsage('gemini-3-6-flash', usage, new Date('2026-12-31T06:00:00Z')), null, 'stale flash rates refuse to derive');

// Fail-closed metadata: a malformed post-promo validFrom disables the model
// even inside the promo window, and an ended window with no replacement
// card still refuses.
const broken: ChatModelDef = { ...argon, settlement: { kind: 'token-rates', inputPer1M: 160, outputPer1M: 800, cachedField: 'unbilled', ratesValidUntil: '2026-12-01T08:00:00Z', postPromoRates: { inputPer1M: 320, outputPer1M: 1600, validFrom: 'not-a-date' } } };
assert.equal(llmActiveTokenRates(broken, new Date('2026-11-28T00:00:00Z')), null, 'malformed validFrom fails closed');
assert(!llmRatesCurrent(broken, new Date('2026-11-28T00:00:00Z')));
const expired: ChatModelDef = { ...argon, settlement: { kind: 'token-rates', inputPer1M: 160, outputPer1M: 800, cachedField: 'unbilled', ratesValidUntil: '2026-12-01T08:00:00Z' } };
assert(!llmRatesCurrent(expired, postStart), 'ended window without a replacement card still gates out');

console.log('PASS: argon promo gate 2026-12-01T08:00:00Z with post-promo card 320/1600; flash gate unchanged; malformed metadata fails closed');
