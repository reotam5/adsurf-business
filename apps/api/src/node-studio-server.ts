import{getMarketplaceListing,publishedWorkflow,revokeBuyerCopies}from"./node-studio/marketplace-publications.js";
import './env.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rawBody from 'fastify-raw-body';
import { auth } from './auth.js';
import { makeSignature } from 'better-auth/crypto';
import { signupClientIp } from './studio-signup.js';
import { registerNodeStudioRoutes } from './node-studio/routes.js';
import { containedMediaProbeClient } from './node-studio/contained-media-probe-client.js';
import { containedMediaConverterClient } from './node-studio/media-convert-client.js';
import { registerNodeBillingRoutes } from './node-billing/routes.js';
import { registerBillingHistoryRoutes } from './node-billing/history.js';
import { startPendingInvoicePaidSweeper } from './node-billing/webhook.js';
import { workflowCheckoutCapability } from './node-billing/money-stripe.js';
import * as billing from './node-billing/helpers.js';
import { BillingError } from './node-billing/errors.js';
import { StudioError } from './node-studio/types.js';
import { isSuspended, loadWorkflow } from './node-studio/access.js';

// The revamp has its own HTTP entrypoint. Legacy routes remain in source, but
// cannot be reached through this server. No account or old data is reset.
export const app = Fastify({ logger: true, bodyLimit: 12 * 1024 * 1024, trustProxy: (process.env.STUDIO_TRUSTED_PROXIES ?? "").split(",").filter(Boolean) });
const webOrigin = process.env.WEB_URL ?? 'http://localhost:5173';
const trustedOrigins = new Set([webOrigin, process.env.PUBLIC_URL, 'http://localhost:5173', 'http://127.0.0.1:5173'].filter(Boolean));
await app.register(cors, { origin: [...trustedOrigins] as string[], credentials: true });
// Generous transport bound; per-kind caps are enforced in the upload route (video 200MB needs headroom).
await app.register(multipart, { limits: { fileSize: 210 * 1024 * 1024, files: 1 } });
await app.register(rawBody, { field: 'rawBody', global: false, runFirst: true });
app.addHook('onRequest', async (request, reply) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  // Auth performs its own origin validation. Signed Stripe webhooks do not
  // carry a browser origin and are validated in the billing handler.
  if (request.url.startsWith('/api/auth/') || request.url.includes('/webhook')) return;
  const origin = request.headers.origin;
  if (origin && !trustedOrigins.has(origin)) {
    return reply.code(403).send({ error: { code: 'origin_not_allowed', message: 'この送信元からの操作は許可されていません。' } });
  }
});
app.all('/api/auth/*', async (request, reply) => {
  const url = new URL(request.url, webOrigin);
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) value.forEach(v => headers.append(key, v));
    else if (value !== undefined) headers.set(key, value);
  }
  headers.delete('x-studio-client-ip');
  const clientIp = signupClientIp(request);
  if (clientIp) headers.set('x-studio-client-ip', clientIp);
  const response = await auth.handler(new Request(url, {
    method: request.method,
    headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : JSON.stringify(request.body),
  }));
  reply.status(response.status);
  response.headers.forEach((value, name) => { if (name.toLowerCase() !== 'set-cookie') reply.header(name, value); });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) reply.header('set-cookie', cookies);
  return reply.send(response.body ? await response.text() : null);
});
// Dev-only review fixture (mirrors server.ts /api/dev/open-project): loopback +
// NODE_ENV=development ONLY. Creates a session for the given workflow's owner and sets
// the signed session cookie, so UI verification can use the app's own auth instead of
// hand-built cookies. Unavailable (404) in any other environment.
app.get('/api/studio/dev/open-workflow/:id', async (request: any, reply) => {
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip);
  if (process.env.NODE_ENV !== 'development' || !loopback) return reply.code(404).send({ error: 'Not Found' });
  const workflow = await loadWorkflow(request.params.id);
  if (!workflow) return reply.code(404).send({ error: 'Not Found' });
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(workflow.ownerId);
  const cookie = context.authCookies.sessionToken;
  const signedToken = `${session.token}.${await makeSignature(session.token, context.secret)}`;
  const attributes = [
    'Path=/', 'HttpOnly', `SameSite=${cookie.attributes.sameSite ?? 'Lax'}`,
    `Max-Age=${Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000))}`,
    ...(cookie.attributes.secure ? ['Secure'] : []),
  ];
  reply.header('Set-Cookie', `${cookie.name}=${encodeURIComponent(signedToken)}; ${attributes.join('; ')}`);
  return reply.redirect(`${webOrigin}/studio/${workflow.id}`);
});
app.addHook('preHandler', async (request, reply) => {
  // Upload storage remains disabled. Copy checks actual graph references after ACL in its route.
  if (request.method === 'POST' && request.url.split('?')[0] === '/api/studio/uploads' && process.env.STUDIO_ASSET_WRITES_ENABLED !== '1') {
    return reply.code(503).send({ error: { code: 'asset_writes_disabled', message: '素材の保存・コピーは現在確認中です。' } });
  }
  if (request.url.split('?')[0] === '/api/studio/billing/webhook' && process.env.STUDIO_BILLING_WEBHOOK_ENABLED !== 'true') {
    return reply.code(503).send({ error: { code: 'webhook_disabled', message: '決済の受付はまだ有効になっていません。' } });
  }
  if (!request.url.startsWith('/api/studio/') || request.url === '/api/studio/billing/webhook') return;
  // Catalog and restricted share metadata remain public. Private endpoints all
  // use this common verified-email and suspension gate, in addition to their
  // resource-specific authorization. Never let billing bypass studio moderation.
  const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
  if (session?.user) {
    if (!session.user.emailVerified) return reply.code(403).send({ error: { code: 'email_verification_required', message: 'メールアドレスを確認してください。' } });
    if (await isSuspended(session.user.id)) return reply.code(403).send({ error: { code: 'account_suspended', message: 'このアカウントは停止されています。' } });
  }
});
app.setErrorHandler((error, request, reply) => {
  if (error instanceof StudioError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
  if (error instanceof BillingError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
  const err = error as { statusCode?: number; message?: string };
  const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
  if (status >= 500) request.log.error(error);
  return reply.code(status).send({ error: { code: status === 413 ? 'upload_too_large' : 'request_failed', message: status >= 500 ? '処理に失敗しました。時間をおいてお試しください。' : (err.message ?? '処理に失敗しました。') } });
});
registerNodeBillingRoutes(app, {
  isUserSuspended: isSuspended, getMarketplaceListing, revokeBuyerCopies,
  lookupWorkflow: async id => {
    const draft = await loadWorkflow(id);
    const row=draft?await publishedWorkflow(draft):null;
    // Cash price is the persisted price_jpy column ONLY (DCA cash-price migration).
    // NULL stays NULL: never convert legacy credits to money or label a paid
    // workflow free by guessing; the checkout route fails closed on NULL.
    return row ? { id: row.id, ownerId: row.ownerId, name: row.name, version: row.version, priceJpy: row.priceJpy ?? null, priceCredits: row.priceCredits, visibility: row.visibility, status: row.status === "active" ? "active" : "suspended", sellerSuspended: await isSuspended(row.ownerId) } : null;
  },
});
registerBillingHistoryRoutes(app); // CRH: read-only credit usage history
const probeSocket = process.env.STUDIO_CONTAINED_PROBE_SOCKET;
registerNodeStudioRoutes(app, { billing, saleCapability: () => {
  const c = workflowCheckoutCapability();
  return { enabled: c.workflowPurchasesEnabled, note: c.workflowPurchaseNote ?? null };
}, ...(probeSocket ? { mediaProbe: containedMediaProbeClient(probeSocket), mediaConverter: containedMediaConverterClient(probeSocket) } : {}) });
app.get('/api/health', async () => ({ ok: true, app: 'adsurf-node-studio', version: 'revamp' }));
app.get('/api/me', async (request, reply) => {
  const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
  if (!session?.user) return reply.code(401).send({ error: { code: 'unauthenticated', message: 'ログインが必要です。' } });
  const admins = new Set((process.env.ADMIN_EMAILS ?? 'reotamai5@gmail.com').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  return { user: session.user, isAdmin: admins.has(session.user.email.toLowerCase()) };
});
// Staging deploy remains gated on current feature modules and browser verification.
const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3100);
if (process.argv[1]?.endsWith('node-studio-server.js')) {
  // RDY crash backstop: reconcile durable pending invoice.paid events app-side (see webhook.ts).
  startPendingInvoicePaidSweeper((level, obj, msg) => {
    const line = { ...obj, msg };
    if (level === 'error') console.error(line); else console.warn(line);
  });
  await app.listen({ port, host: '0.0.0.0' });
}
