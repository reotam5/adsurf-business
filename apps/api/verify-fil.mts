// FIL end-to-end verification on fixture data only. Never touches user data.
// Own Fastify instance (no shared API process), real dev DB + real dev storage.
import { readFileSync } from 'node:fs';
for (const line of readFileSync('/Users/reotamai/adsurf-build/.env', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const ROOT = '/Users/reotamai/adsurf-build';
const results = [];
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); };

const { db } = await import(ROOT + '/apps/api/src/db/index.ts');
const { studioAssets, studioWorkflows } = await import(ROOT + '/apps/api/src/db/node-studio-schema.ts');
const { sql, and, eq, inArray } = await import(ROOT + '/node_modules/drizzle-orm/index.js');
const { default: Fastify } = await import(ROOT + '/node_modules/fastify/fastify.js');
const { registerAssetDeleteRoutes } = await import(ROOT + '/apps/api/src/node-studio/asset-delete-routes.ts');
const { registerAssetLibraryRoutes } = await import(ROOT + '/apps/api/src/node-studio/asset-library-routes.ts');
const { putBytes, objectAbsent } = await import(ROOT + '/apps/api/src/node-studio/storage.ts');
const { auth } = await import(ROOT + '/apps/api/src/auth.ts');
const { makeSignature } = await import(ROOT + '/node_modules/better-auth/dist/crypto/index.mjs');

const U1 = 'FILFIX1', U2 = 'FILFIX2';
const now = new Date();
const wf1 = crypto.randomUUID(), wf2 = crypto.randomUUID();
const aRef = crypto.randomUUID(), aFree = crypto.randomUUID(), aOrig = crypto.randomUUID(), aDeriv = crypto.randomUUID(), aStamp = crypto.randomUUID();

async function sessionCookie(uid) {
  const ctx = await auth.$context;
  const s = await ctx.internalAdapter.createSession(uid);
  const signed = `${s.token}.${await makeSignature(s.token, ctx.secret)}`;
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(signed)}`;
}

const app = Fastify();
registerAssetLibraryRoutes(app);
registerAssetDeleteRoutes(app);

try {
  await db.execute(sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values (${U1}, 'filfix1', 'filfix1@example.invalid', true, now(), now()), (${U2}, 'filfix2', 'filfix2@example.invalid', true, now(), now()) on conflict (id) do nothing`);
  const c1 = await sessionCookie(U1), c2 = await sessionCookie(U2);

  const graphRef = { nodes: [{ id: 'n1', type: 'upload', position: { x: 0, y: 0 }, data: { label: 'u', kind: 'upload', assetId: aRef } }], edges: [] };
  await db.insert(studioWorkflows).values([
    { id: wf1, ownerId: U1, name: 'FIL fixture wf1', graph: graphRef },
    { id: wf2, ownerId: U1, name: 'FIL fixture wf2', graph: { nodes: [], edges: [] } },
  ]);
  const uploadRow = (id, name) => ({ id, workflowId: null, runId: null, userId: U1, kind: 'image', source: 'upload', acquisitionKind: 'direct_upload', acquisitionRecordedAt: new Date(), objectKey: `fil-fixture/${id}.png`, fileName: name, contentType: 'image/png', sizeBytes: 3 });
  await db.insert(studioAssets).values([uploadRow(aRef, 'fixture-referenced.png'), uploadRow(aFree, 'fixture-free.png'), uploadRow(aOrig, 'fixture-orig.png'), { ...uploadRow(aStamp, 'fixture-stamped.png'), uploadedViaWorkflowId: wf2 }]);
  await db.insert(studioAssets).values({ ...uploadRow(aDeriv, 'fixture-orig.png'), normalizedFromAssetId: aOrig, objectKey: `fil-fixture/${aDeriv}.png` });
  // real bytes for the free asset so storage deletion is genuinely exercised
  await putBytes(`fil-fixture/${aFree}.png`, Buffer.from([1, 2, 3]), 'image/png');

  // 1. references endpoint lists the referencing workflow
  let r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/references`, headers: { cookie: c1 } });
  const refs = r.json();
  check('references lists wf1', r.statusCode === 200 && refs.references?.some(x => x.workflowId === wf1 && x.name === 'FIL fixture wf1'), JSON.stringify(refs).slice(0, 160));

  // 2. delete blocked with 409 while referenced
  r = await app.inject({ method: 'DELETE', url: `/api/studio/assets/${aRef}`, headers: { cookie: c1 } });
  check('delete referenced -> 409', r.statusCode === 409 && r.json()?.error?.code === 'asset_in_use', `status=${r.statusCode} ${r.body.slice(0, 120)}`);

  // 3. library groups the single-referenced upload under wf1
  r = await app.inject({ method: 'GET', url: '/api/studio/assets', headers: { cookie: c1 } });
  const lib = r.json();
  const libRef = lib.assets?.find(a => a.id === aRef);
  const libFree = lib.assets?.find(a => a.id === aFree);
  check('library: referenced upload grouped under wf1', libRef?.workflowId === wf1, `got ${libRef?.workflowId}`);
  check('library: unreferenced upload stays unfiled', libFree?.workflowId === null, `got ${libFree?.workflowId}`);
  const libStamp = lib.assets?.find(a => a.id === aStamp);
  check('library: stamped upload grouped under its origin workflow', libStamp?.workflowId === wf2, `got ${libStamp?.workflowId}`);
  check('library: derivative hidden', !lib.assets?.some(a => a.id === aDeriv));
  check('library: source distinguishes upload', libRef?.source === 'upload');

  // 4. second referencing workflow -> no origin claim, back to unfiled
  await db.update(studioWorkflows).set({ graph: graphRef }).where(eq(studioWorkflows.id, wf2));
  r = await app.inject({ method: 'GET', url: '/api/studio/assets', headers: { cookie: c1 } });
  const libRef2 = r.json().assets?.find(a => a.id === aRef);
  check('library: multi-referenced upload unfiled (no origin claim)', libRef2?.workflowId === null, `got ${libRef2?.workflowId}`);

  // 5. unauthenticated / foreign user
  r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/references` });
  check('references requires auth', r.statusCode === 401 || r.statusCode === 403, `status=${r.statusCode}`);
  r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/references`, headers: { cookie: c2 } });
  check('references foreign user -> 404', r.statusCode === 404, `status=${r.statusCode}`);
  r = await app.inject({ method: 'DELETE', url: `/api/studio/assets/${aFree}`, headers: { cookie: c2 } });
  check('delete foreign user -> 404', r.statusCode === 404, `status=${r.statusCode}`);

  // 6. successful delete of unreferenced asset: row + object both gone
  r = await app.inject({ method: 'DELETE', url: `/api/studio/assets/${aFree}`, headers: { cookie: c1 } });
  const gone = await db.select({ id: studioAssets.id }).from(studioAssets).where(eq(studioAssets.id, aFree));
  check('delete unreferenced -> ok', r.statusCode === 200 && r.json()?.ok === true, `status=${r.statusCode} ${r.body.slice(0, 120)}`);
  check('deleted row gone from DB', gone.length === 0);
  check('deleted object gone from storage', await objectAbsent(`fil-fixture/${aFree}.png`));

  // 7. delete original removes its normalization derivative too
  r = await app.inject({ method: 'DELETE', url: `/api/studio/assets/${aOrig}`, headers: { cookie: c1 } });
  const derivGone = await db.select({ id: studioAssets.id }).from(studioAssets).where(inArray(studioAssets.id, [aOrig, aDeriv]));
  check('delete original removes derivative row', r.statusCode === 200 && derivGone.length === 0, `status=${r.statusCode} left=${derivGone.length}`);

  // 7b. download redirects to a signed attachment URL with the real file name
  r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/download`, headers: { cookie: c1 } });
  const loc = r.headers.location || '';
  check('download -> 302 signed attachment', r.statusCode === 302 && loc.includes('response-content-disposition=attachment') && loc.includes('fixture-referenced'), `status=${r.statusCode} ${loc.slice(0, 120)}`);
  r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/download`, headers: { cookie: c2 } });
  check('download foreign user -> 404', r.statusCode === 404, `status=${r.statusCode}`);
  r = await app.inject({ method: 'GET', url: `/api/studio/assets/${aRef}/download` });
  check('download requires auth', r.statusCode === 401 || r.statusCode === 403, `status=${r.statusCode}`);

  // 8. unblocking the reference makes delete succeed
  await db.update(studioWorkflows).set({ graph: { nodes: [], edges: [] } }).where(inArray(studioWorkflows.id, [wf1, wf2]));
  r = await app.inject({ method: 'DELETE', url: `/api/studio/assets/${aRef}`, headers: { cookie: c1 } });
  check('delete after reference removed -> ok', r.statusCode === 200 && r.json()?.ok === true, `status=${r.statusCode}`);
} catch (e) {
  results.push('ERROR ' + (e?.stack || e));
} finally {
  await db.delete(studioAssets).where(inArray(studioAssets.id, [aRef, aFree, aOrig, aDeriv, aStamp])).catch(() => {});
  await db.delete(studioWorkflows).where(inArray(studioWorkflows.id, [wf1, wf2])).catch(() => {});
  await db.execute(sql`delete from session where user_id in (${U1}, ${U2})`).catch(() => {});
  await db.execute(sql`delete from "user" where id in (${U1}, ${U2})`).catch(() => {});
}
console.log(results.join('\n'));
process.exit(results.some(r => r.startsWith('FAIL') || r.startsWith('ERROR')) ? 1 : 0);
