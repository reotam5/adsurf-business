import './env.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rawBody from 'fastify-raw-body';
import { auth } from './auth.js';
import { signupClientIp } from './studio-signup.js';

// The revamp has its own HTTP entrypoint. Legacy routes remain in source, but
// cannot be reached through this server. No account or old data is reset.
export const app = Fastify({ logger: true, bodyLimit: 12 * 1024 * 1024, trustProxy: (process.env.STUDIO_TRUSTED_PROXIES ?? "").split(",").filter(Boolean) });
const webOrigin = process.env.WEB_URL ?? 'http://localhost:5173';
const trustedOrigins = new Set([webOrigin, process.env.PUBLIC_URL, 'http://localhost:5173', 'http://127.0.0.1:5173'].filter(Boolean));
await app.register(cors, { origin: [...trustedOrigins] as string[], credentials: true });
await app.register(multipart, { limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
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
  response.headers.forEach((value, name) => reply.header(name, value));
  return reply.send(response.body ? await response.text() : null);
});
app.get('/api/health', async () => ({ ok: true, app: 'adsurf-node-studio', version: 'revamp' }));
app.get('/api/me', async (request, reply) => {
  const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
  if (!session?.user) return reply.code(401).send({ error: { code: 'unauthenticated', message: 'ログインが必要です。' } });
  const admins = new Set((process.env.ADMIN_EMAILS ?? 'reotamai5@gmail.com').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  return { user: session.user, isAdmin: admins.has(session.user.email.toLowerCase()) };
});
// Feature route registrations are added after their independently-owned modules
// are integrated and reviewed. This entrypoint is not deployed as a shell.
const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3100);
if (process.argv[1]?.endsWith('node-studio-server.js')) await app.listen({ port, host: '0.0.0.0' });
