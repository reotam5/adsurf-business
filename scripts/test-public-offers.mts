// Run against an empty disposable loopback database only:
// DATABASE_URL=postgres://.../adsurf_public_offers_test_<digits> node --import tsx scripts/test-public-offers.mts
import assert from 'node:assert/strict';
import Fastify from 'fastify';
const url = new URL(process.env.DATABASE_URL ?? '');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/adsurf_public_offers_test_\d+$/.test(url.pathname)) {
  throw new Error('Use an isolated loopback adsurf_public_offers_test_<digits> database.');
}
process.env.BETTER_AUTH_SECRET = 'isolated-public-offers-fixture-not-production';
process.env.API_URL = 'http://127.0.0.1:3100';
process.env.WEB_URL = 'http://127.0.0.1:4175';
process.env.STUDIO_BACKGROUND_ENABLED = '0';
const {sql} = await import('../apps/api/src/db/index.js');
const {registerNodeBillingRoutes} = await import('../apps/api/src/node-billing/routes.js');
const app = Fastify();
registerNodeBillingRoutes(app, {isUserSuspended: async () => false, getStripeClient: async () => { throw new Error('Stripe must not be called'); }});
const endpoint = '/api/studio/billing/public-offers';
let owned = false;
try {
  assert.equal((await sql`SELECT to_regclass('studio_plan_sales') AS name`)[0].name, null, 'Fixture database must be empty');
  await sql`CREATE TABLE studio_plan_sales (id text PRIMARY KEY, plan_key text, status text, version integer, terms jsonb, monthly_stripe_price_id text, annual_stripe_price_id text)`;
  owned = true;
  const get = async () => {
    const reply = await app.inject({url:endpoint});
    assert.equal(reply.statusCode, 200, reply.body);
    return reply.json();
  };
  let offers = await get();
  assert.equal(offers.plans.length, 3);
  assert(offers.plans.every((p:any) => !p.published && p.monthlyChargeMinor === null && p.annualChargeMinor === null && !p.monthlyAvailable && !p.annualAvailable));
  console.log('PASS unauthenticated endpoint: no published rows means no invented plan prices or availability');
  const terms = {currency:'usd',monthlyPriceCents:2700,annualMonthlyPriceCents:2100,monthlyCredits:600,annualMonthlyCredits:650,monthlyCompareCents:null,annualMonthlyCompareCents:null};
  await sql`INSERT INTO studio_plan_sales VALUES ('published-fixture','plan_intro','published',1,${JSON.stringify(terms)}::jsonb,'price_fixture_month','price_fixture_year')`;
  await sql`INSERT INTO studio_plan_sales VALUES ('draft-fixture','plan_intro','draft',2,${JSON.stringify({...terms,monthlyPriceCents:999999})}::jsonb,NULL,NULL)`;
  process.env.STUDIO_BILLING_EFFECTS_ENABLED='true';
  process.env.STUDIO_BILLING_WEBHOOK_ENABLED='true';
  process.env.STUDIO_PLAN_SALES_ENABLED='1';
  process.env.STUDIO_USD_PACK_SALES_ENABLED='1';
  delete process.env.STUDIO_PLAN_SALES_QA_USER_ID;
  offers = await get();
  assert.equal(offers.plans[0].monthlyChargeMinor,2700);
  assert.equal(offers.plans[0].annualChargeMinor,25200);
  assert.equal(offers.plans[0].annualMonthlyEquivalentMinor,2100);
  assert.equal(offers.plans[0].monthlyCredits,600);
  assert.equal(offers.plans[0].annualMonthlyCredits,650);
  assert(offers.plans[0].monthlyAvailable && offers.plans[0].annualAvailable);
  assert(!JSON.stringify(offers).includes('999999'));
  assert(!JSON.stringify(offers).includes('price_fixture'));
  assert.deepEqual(offers.packs.map((p:any) => [p.credits,p.priceMinor]),[[350,1999],[900,4999],[1800,9999]]);
  console.log('PASS published sale is authoritative, annual upfront amount is exact, draft data and Stripe IDs stay private, packs use canonical catalog');
  for (const key of ['STUDIO_BILLING_EFFECTS_ENABLED','STUDIO_BILLING_WEBHOOK_ENABLED','STUDIO_PLAN_SALES_ENABLED']) {
    const previous=process.env[key];process.env[key]='0';
    const gated = await get();
    assert(!gated.plans[0].monthlyAvailable && !gated.plans[0].annualAvailable);
    assert.equal(gated.plans[0].monthlyChargeMinor,2700);
    process.env[key]=previous;
  }
  process.env.STUDIO_PLAN_SALES_QA_USER_ID='private-fixture-user';
  assert(!(await get()).plans[0].monthlyAvailable);
  delete process.env.STUDIO_PLAN_SALES_QA_USER_ID;
  console.log('PASS effect, webhook, sales, and QA-only gates never advertise public purchase availability');
  await sql`UPDATE studio_plan_sales SET terms=${JSON.stringify({...terms,monthlyPriceCents:-1})}::jsonb WHERE status='published'`;
  assert((await app.inject({url:endpoint})).statusCode >= 400);
  console.log('PASS invalid published terms fail closed instead of displaying a fallback price');
} finally {
  await app.close();
  if (owned) await sql`DROP TABLE studio_plan_sales`;
  await sql.end();
}
