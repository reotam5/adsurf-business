// TRK #58: fixture harness for server-side purchase conversion dispatch.
// Drives the REAL HTTP dispatch path (dispatchWithSecrets) against local stub
// receivers standing in for Meta CAPI / TikTok Events API / GA4 Measurement
// Protocol via the ADSURF_CONVERSIONS_*_BASE_URL overrides. Asserts payload
// shape, hashing, token transport, per-destination failure isolation, the
// zero-config inert case, and that tokens never reach the logs.
// Run: npx tsx scripts/test-conversion-dispatch.mts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  dispatchWithSecrets,
  validateAttribution,
  attributionFromMetadata,
  type ConversionSecrets,
  type PurchaseConversion,
} from '../apps/api/src/node-billing/conversions.js';

type Captured = { path: string; headers: http.IncomingHttpHeaders; body: any };
const captured: Record<string, Captured[]> = { meta: [], tiktok: [], ga: [] };
const behavior: Record<string, number> = { meta: 200, tiktok: 200, ga: 200 };

const server = http.createServer((req, res) => {
  const lane = req.url?.startsWith('/meta') ? 'meta' : req.url?.startsWith('/tiktok') ? 'tiktok' : 'ga';
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    captured[lane].push({ path: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    res.writeHead(behavior[lane], { 'Content-Type': 'application/json' });
    res.end('{}');
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;
process.env.ADSURF_CONVERSIONS_META_BASE_URL = `http://127.0.0.1:${port}/meta`;
process.env.ADSURF_CONVERSIONS_TIKTOK_BASE_URL = `http://127.0.0.1:${port}/tiktok`;
process.env.ADSURF_CONVERSIONS_GA_BASE_URL = `http://127.0.0.1:${port}/ga`;

const META_TOKEN = 'meta-secret-token-AAA';
const TIKTOK_TOKEN = 'tiktok-secret-token-BBB';
const GA_SECRET = 'ga-secret-CCC';
const allSecrets: ConversionSecrets = {
  gaId: 'G-TEST123', gaSecret: GA_SECRET,
  metaPixel: '1234567890', metaToken: META_TOKEN,
  tiktokPixel: 'TTPIXEL1', tiktokToken: TIKTOK_TOKEN,
};
const input: PurchaseConversion = {
  eventId: 'cs_test_abc123', userId: 'user_42', email: 'Buyer@Example.com ',
  valueUsd: 25, currency: 'usd', itemKey: 'credits_100', kind: 'pack',
  clickIds: { fbclid: 'fbclid123', fbp: 'fb.1.111.222', ttclid: 'ttclid456', gclid: 'gclid789' },
  occurredAt: new Date('2026-11-22T08:00:00Z'),
};
const logCalls: { obj: any; msg: string }[] = [];
const log = (level: string, obj: any, msg: string) => { logCalls.push({ obj, msg }); };

// 1. All destinations configured, all receivers 200.
const accepted1 = await dispatchWithSecrets(input, allSecrets, log as any);
assert.deepEqual([...accepted1].sort(), ['ga4', 'meta', 'tiktok']);
assert.equal(captured.meta.length, 1);
const meta = captured.meta[0];
assert.ok(meta.path.startsWith('/meta/1234567890/events'));
assert.ok(meta.path.includes(`access_token=${META_TOKEN}`));
const md = meta.body.data[0];
assert.equal(md.event_name, 'Purchase');
assert.equal(md.event_id, 'cs_test_abc123');
assert.equal(md.event_time, Math.floor(new Date('2026-11-22T08:00:00Z').getTime() / 1000));
assert.equal(md.action_source, 'website');
assert.deepEqual(md.custom_data, { currency: 'USD', value: 25 });
// Email trimmed + lowercased before hashing.
assert.deepEqual(md.user_data.em, [createHash('sha256').update('buyer@example.com').digest('hex')]);
assert.deepEqual(md.user_data.external_id, [createHash('sha256').update('user_42').digest('hex')]);
// fbc derived from fbclid when the cookie is absent.
assert.match(md.user_data.fbc, /^fb\.1\.\d+\.fbclid123$/);
assert.equal(md.user_data.fbp, 'fb.1.111.222');

const tt = captured.tiktok[0];
assert.equal(tt.path, '/tiktok/event/track/');
assert.equal(tt.headers['access-token'], TIKTOK_TOKEN);
const td = tt.body.data[0];
assert.equal(tt.body.event_source, 'web');
assert.equal(tt.body.event_source_id, 'TTPIXEL1');
assert.equal(td.event, 'CompletePayment');
assert.equal(td.event_id, 'cs_test_abc123');
assert.equal(td.user.ttclid, 'ttclid456');
assert.equal(td.user.email, createHash('sha256').update('buyer@example.com').digest('hex'));
assert.deepEqual(td.properties, { currency: 'USD', value: 25, content_type: 'product', content_name: 'credits_100' });

const ga = captured.ga[0];
assert.ok(ga.path.startsWith('/ga?'));
assert.ok(ga.path.includes('measurement_id=G-TEST123'));
assert.ok(ga.path.includes(`api_secret=${GA_SECRET}`));
assert.equal(ga.body.client_id, 'server.user_42');
assert.equal(ga.body.events[0].name, 'purchase');
assert.equal(ga.body.events[0].params.transaction_id, 'cs_test_abc123');
assert.equal(ga.body.events[0].params.value, 25);
assert.equal(ga.body.events[0].params.currency, 'USD');
assert.deepEqual(ga.body.events[0].params.items, [{ item_id: 'credits_100', item_name: 'credits_100', price: 25, quantity: 1 }]);

// 2. TikTok receiver 500s: meta + GA4 still accepted, failure logged, no throw.
captured.meta = []; captured.tiktok = []; captured.ga = [];
behavior.tiktok = 500;
const accepted2 = await dispatchWithSecrets(input, allSecrets, log as any);
assert.deepEqual([...accepted2].sort(), ['ga4', 'meta']);
assert.equal(captured.tiktok.length, 1);
assert.equal(logCalls.length, 1);
assert.equal(logCalls[0].obj.destination, 'tiktok');
assert.match(logCalls[0].obj.err, /tiktok_events_http_500/);
behavior.tiktok = 200;

// 3. Only GA4 configured: other destinations never called.
captured.meta = []; captured.tiktok = []; captured.ga = [];
const accepted3 = await dispatchWithSecrets(input, { gaId: 'G-X', gaSecret: GA_SECRET, metaPixel: null, metaToken: null, tiktokPixel: null, tiktokToken: null }, log as any);
assert.deepEqual(accepted3, ['ga4']);
assert.equal(captured.meta.length, 0);
assert.equal(captured.tiktok.length, 0);
assert.equal(captured.ga.length, 1);

// 4. Nothing configured / invalid amount: fully inert.
captured.ga = [];
assert.deepEqual(await dispatchWithSecrets(input, { gaId: null, gaSecret: null, metaPixel: null, metaToken: null, tiktokPixel: null, tiktokToken: null }, log as any), []);
assert.deepEqual(await dispatchWithSecrets({ ...input, valueUsd: 0 }, allSecrets, log as any), []);
assert.deepEqual(await dispatchWithSecrets({ ...input, valueUsd: NaN }, allSecrets, log as any), []);
assert.equal(captured.ga.length, 0);

// 5. Explicit fbc cookie wins over the derived one.
captured.meta = [];
await dispatchWithSecrets({ ...input, clickIds: { fbc: 'fb.1.999.realcookie', fbclid: 'ignored' } }, allSecrets, log as any);
assert.equal(captured.meta[0].body.data[0].user_data.fbc, 'fb.1.999.realcookie');

// 5b. GA4 browser continuity: the _ga-derived client id wins over the synthetic one, and
// gclid rides the event params for the GA4/Google Ads link.
captured.ga = [];
await dispatchWithSecrets({ ...input, clickIds: { ga_cid: '111.222', gclid: 'gclid789' } }, { gaId: 'G-X', gaSecret: GA_SECRET, metaPixel: null, metaToken: null, tiktokPixel: null, tiktokToken: null }, log as any);
assert.equal(captured.ga[0].body.client_id, '111.222');
assert.equal(captured.ga[0].body.events[0].params.gclid, 'gclid789');
captured.ga = [];
await dispatchWithSecrets({ ...input, clickIds: null }, { gaId: 'G-X', gaSecret: GA_SECRET, metaPixel: null, metaToken: null, tiktokPixel: null, tiktokToken: null }, log as any);
assert.equal(captured.ga[0].body.client_id, 'server.user_42');
assert.equal(captured.ga[0].body.events[0].params.gclid, undefined);

// 6. Attribution validation: strict shape, unknown keys dropped, bad values rejected.
assert.deepEqual(validateAttribution({ fbclid: 'abc.DEF-123:xyz', gclid: 'g1', ga_cid: '111.222' }), { fbclid: 'abc.DEF-123:xyz', gclid: 'g1', ga_cid: '111.222' });
assert.deepEqual(validateAttribution({ fbclid: 'ok', unknown: 'drop-me' }), { fbclid: 'ok' });
assert.equal(validateAttribution({ fbclid: 'has space' }), null);
assert.equal(validateAttribution({ fbclid: 'x'.repeat(201) }), null);
assert.equal(validateAttribution({ fbclid: 42 }), null);
assert.equal(validateAttribution('fbclid=abc'), null);
assert.equal(validateAttribution(null), null);
assert.equal(validateAttribution({}), null);
assert.deepEqual(attributionFromMetadata({ fbclid: 'f1', ttclid: 't1', ga_cid: '111.222', unrelated: 'x' }), { fbclid: 'f1', ttclid: 't1', ga_cid: '111.222' });
assert.equal(attributionFromMetadata({ unrelated: 'x' }), null);
assert.equal(attributionFromMetadata(undefined), null);

// 7. Tokens never appear in any log output.
const logText = JSON.stringify(logCalls);
for (const token of [META_TOKEN, TIKTOK_TOKEN, GA_SECRET]) assert.ok(!logText.includes(token), `token leaked into logs: ${token}`);

server.close();
console.log('CONVERSION_DISPATCH_ASSERTIONS_PASS_61 (literal assert-call count, incl. 3-iteration token-leak loop; real HTTP path vs local stub receivers; Stripe webhook signature path covered by webhook handler review, end-to-end Stripe delivery not exercised)');
