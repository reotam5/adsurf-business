// Candidate: a dedicated direct-PG session serializes compose ownership.
// Session locks are NOT the write fence: the DB owner token is checked inside
// every finalizer transaction, including when this session silently dies.
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import net from "node:net";

// Three missed independent 60s DB heartbeats before takeover. The direct
// session lock blocks a healthy owner regardless of elapsed time; the token
// fences a process whose session died. Timing is not a retention policy.
export const COMPOSE_RECOVERY_GRACE_SECONDS = 180;

export function validateComposeDirectUrl(raw: string | undefined): string {
  if (!raw) throw new Error("direct PG compose ownership connection not configured");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("invalid compose direct PG URL");
  }

  // Qualified service uses one literal RFC1918 Docker-network IP. Do not
  // silently downgrade TLS, follow DNS, or reinterpret multi-host/socket URLs.
  const parts = u.hostname.split(".").map(Number);
  const ipv4 =
    parts.length === 4 &&
    parts.every((n, i) => Number.isInteger(n) && n >= 0 && n <= 255 && String(n) === u.hostname.split(".")[i]);
  const privateIP =
    ipv4 &&
    (parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168));
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    !privateIP ||
    u.search ||
    u.hash ||
    !u.pathname ||
    u.pathname === "/"
  )
    throw new Error(
      "unsupported compose direct PG URL: single private IPv4, database, and no query/TLS/socket options required",
    );
  if (u.port && (!/^\d+$/.test(u.port) || +u.port < 1 || +u.port > 65535))
    throw new Error("invalid compose direct PG port");
  return raw;
}

export type ComposeOwner = { token: string; pulse: () => Promise<void> };

export async function withComposeOwner<T>(run: (owner: ComposeOwner) => Promise<T>): Promise<T | undefined> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL required");
  // Explicit direct URL is mandatory when session-lock behavior is needed.
  // Never silently assume a transaction-pooler connection supports this lock.
  const direct = validateComposeDirectUrl(process.env.STUDIO_COMPOSE_DIRECT_DATABASE_URL);
  let sessionHealthy = true;
  const sockets = new Set<net.Socket>();
  const client = postgres(direct, {
    max: 1,
    idle_timeout: 0,
    connect_timeout: 15,
    max_lifetime: 0,
    onclose: () => {
      sessionHealthy = false;
    },
    socket: async (options: any) => {
      const socket = net.createConnection({ host: options.host[0], port: options.port[0] });
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      return socket;
    },
  } as Parameters<typeof postgres>[1]);
  const conn = await client.reserve();
  let held = false;
  try {
    await conn`SET statement_timeout = '5s'`;
    const r = await conn`SELECT pg_try_advisory_lock(717231,1) AS ok, pg_backend_pid() AS pid`;
    held = r[0]?.ok === true;
    if (!held) return;
    const backendPid = r[0].pid;
    let inFlight: Promise<void> | null = null;
    const owner = {
      token: randomUUID(),
      pulse: () => {
        if (inFlight) return inFlight; // heartbeat and inline gates share liveness IO
        inFlight = (async () => {
          if (!sessionHealthy) throw new Error("compose ownership backend disconnected");
          let timer: ReturnType<typeof setTimeout>;
          try {
            const r = await Promise.race([
              conn`SELECT pg_backend_pid()=${backendPid} AND EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND classid=717231::oid AND objid=1::oid AND objsubid=2) AS ok`,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  for (const socket of sockets) socket.destroy();
                  void client.end({ timeout: 0 }).catch(() => {});
                  reject(new Error("compose ownership pulse deadline"));
                }, 6000);
              }),
            ]).finally(() => clearTimeout(timer!));
            if (r[0]?.ok !== true) throw new Error("compose ownership session lost");
          } catch (error) {
            sessionHealthy = false;
            throw error;
          }
        })().finally(() => {
          inFlight = null;
        });
        return inFlight;
      },
    };
    return await run(owner);
  } finally {
    // A dead reserved postgres-js socket can throw synchronously during
    // tagged query or release. Cleanup never replaces the workflow result.
    try {
      if (held && sessionHealthy) await conn`SELECT pg_advisory_unlock(717231,1)`;
    } catch {
      sessionHealthy = false;
    }

    try {
      if (sessionHealthy) conn.release();
    } catch {
      sessionHealthy = false;
    }

    if (!sessionHealthy) for (const socket of sockets) socket.destroy();
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        client.end({ timeout: sessionHealthy ? 1 : 0 }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1500);
        }),
      ]);
    } catch {
    } finally {
      clearTimeout(timer!);
    }
  }
}
