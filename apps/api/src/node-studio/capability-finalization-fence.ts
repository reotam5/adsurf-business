import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "pg";
// A new non-reconnecting connection for each bounded unit. Never use a driver
// transaction callback that can outlive loss of its reserved connection.
export class CapabilityFenceRecoveryRequired extends Error {}

let inFlight = 0;
const active = new AsyncLocalStorage<{ runId: string; check: () => Promise<void> }>();

export async function withCapabilityFinalizationFence<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const prior = active.getStore();
  if (prior?.runId === runId) {
    await prior.check();
    return fn();
  }

  if (prior) throw new Error("Cross-run finalization fence nesting is unsupported");
  if (inFlight >= 2) throw new Error("Capability finalization capacity busy; retry without redispatch");
  inFlight++;
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    application_name: "studio-capability-fence",
  });
  let entered = false,
    connected = false,
    transaction = false,
    closing = false;
  let lost: Error | undefined;
  // Keep listeners installed through end: no background error is unhandled.
  const revoke = (error?: Error) => {
    if (!closing && !lost) lost = error ?? new Error("Capability fence connection ended");
  };
  client.on("error", revoke);
  client.on("end", () => revoke());
  const alive = () => {
    if (closing) throw new Error("Capability fence scope is closed");
    if (lost) throw lost;
  };
  const query = async (text: string, values?: unknown[]) => {
    alive();
    try {
      const result = await client.query(text, values);
      alive();
      return result;
    } catch (error) {
      if (!lost && client.getTransactionStatus() === null)
        revoke(error instanceof Error ? error : new Error("Fence query failed"));
      throw error;
    }
  };
  try {
    await client.connect();
    connected = true;
    alive();
    await query("BEGIN");
    transaction = true;
    await query("SET LOCAL lock_timeout = '5s'");
    await query("SET LOCAL statement_timeout = '10s'");
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["capability-finalize:" + runId]);
    entered = true;
    const identity = await query("SELECT pg_backend_pid() AS pid");
    const backend = identity.rows[0]?.pid,
      deadline = Date.now() + 300000;
    const check = async () => {
      alive();
      if (Date.now() > deadline)
        throw new Error("Capability finalization deadline exceeded; retained outcome requires recovery");
      const result = await query("SELECT pg_backend_pid() AS pid");
      if (result.rows[0]?.pid !== backend || client.getTransactionStatus() !== "T")
        throw new Error("Capability fence transaction identity changed");
    };
    const result = await active.run({ runId, check }, async () => {
      await check();
      const value = await fn();
      await check();
      return value;
    });
    await query("COMMIT");
    transaction = false;
    return result;
  } catch (error) {
    // A dead session is retired, never rolled back through a replacement socket.
    if (connected && transaction && !lost) {
      try {
        await query("ROLLBACK");
        transaction = false;
      } catch {}
    }

    if (entered)
      throw new CapabilityFenceRecoveryRequired(
        "Capability finalization interrupted; retained effects require recovery",
        { cause: error },
      );
    throw error;
  } finally {
    closing = true;
    try {
      await client.end();
    } catch {}

    inFlight--;
  }
}

export async function checkCapabilityFinalizationFence(runId: string): Promise<void> {
  const context = active.getStore();
  if (context?.runId !== runId) throw new Error("Capability finalization is not fenced");
  await context.check();
}
