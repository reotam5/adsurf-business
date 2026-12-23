// Effective-time saved-payment-method cleanup. Financial/customer history stays.
// Provider removals cannot roll back with the caller's account transaction.
//
// BOUNDED LEASED WORKER (item 8): provider listing and detachment NEVER run
// inside a lock-held deletion transaction. A purge transaction only prepares
// per-customer control rows and ASSERTS the journal is complete. A
// sweep-driven worker claims one due control row under a short lease, does a
// bounded budget of provider actions per pass with the list cursor persisted
// on the control row, journals each verified result in its own short write,
// and backs off capped retries into an operator-visible 'stalled' state.
// The separate bounded journal connection avoids pool starvation when callers
// hold a transaction/user lock. Journal has no FK into those locked rows.
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { BillingError } from "./errors.js";
import { randomUUID } from "crypto";
const journal = postgres(process.env.DATABASE_URL!, {
  max: 1,
  idle_timeout: 5,
  connect_timeout: 2,
  connection: { statement_timeout: 2000, lock_timeout: 1500, TimeZone: "UTC" },
});

export async function closePaymentCleanupJournal() {
  await journal.end({ timeout: 5 });
}

export async function paymentRemovalAttempted(userId: string): Promise<boolean> {
  const rows =
    await journal`SELECT 1 FROM studio_account_payment_cleanup WHERE user_id=${userId} AND kind IN ('payment_method','legacy_source') AND state IN ('pending','done') LIMIT 1`;
  return rows.length > 0;
}

function hold(): never {
  throw new BillingError(
    "delete_payment_cleanup_incomplete",
    "アカウントの削除は完了していません。保存済みの支払い方法が一部削除されている場合があります。状態を確認してから、もう一度お試しください。",
    409,
  );
}

function ref(v: any): string | null {
  return typeof v === "string" ? v : (v?.id ?? null);
}

function terminal(s: any): boolean {
  return ["succeeded", "canceled"].includes(String(s.status));
}

const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;
// One pass performs at most this many provider actions, then persists its
// cursor and yields. Large accounts (>200 objects) take several passes; no
// pass is long enough to outlive a lease or starve the pool.
const PASS_BUDGET = 25;

type Control = {
  request_id: string;
  user_id: string;
  customer_id: string;
  state: string;
  phase: string | null;
  cursor: string | null;
  work: any;
  attempts: number;
  lease_owner: string | null;
};

async function progress(
  requestId: string,
  userId: string,
  customerId: string,
  objectId: string,
  kind: string,
  state: string,
): Promise<void> {
  await journal`INSERT INTO studio_account_payment_cleanup(request_id,user_id,customer_id,object_id,kind,state)
  VALUES(${requestId}::uuid,${userId},${customerId},${objectId},${kind},${state})
  ON CONFLICT(request_id,customer_id,object_id) DO UPDATE SET state=EXCLUDED.state,updated_at=now()`;
}

async function knownCustomers(ex: any, userId: string): Promise<string[]> {
  const known =
    (await ex.execute(sql`SELECT stripe_test_customer_id AS id FROM studio_billing_customers WHERE user_id=${userId}
  UNION SELECT stripe_customer_id AS id FROM studio_billing_checkout_intents WHERE user_id=${userId}
  UNION SELECT provider_customer_id AS id FROM studio_billing_auxiliary_operations WHERE user_id=${userId}
  UNION SELECT payload->>'customerId' AS id FROM studio_billing_auxiliary_operations WHERE user_id=${userId}`)) as any[];
  return [...new Set(known.map((r) => r.id).filter((id: any) => typeof id === "string" && id))] as string[];
}

// Create control rows for every known customer of this user (idempotent).
// Returns the user's deletion request id, or null when no request exists.
export async function ensurePaymentCleanupControls(userId: string): Promise<string | null> {
  const row = await journal`SELECT request_id FROM studio_account_deletion_requests WHERE user_id=${userId}`;
  if (!row[0]) return null;
  const requestId = String(row[0].request_id);
  for (const customerId of await knownCustomers(db, userId)) {
    await journal`INSERT INTO studio_account_payment_cleanup(request_id,user_id,customer_id,object_id,kind,state,phase)
   VALUES(${requestId}::uuid,${userId},${customerId},${customerId},'customer','pending','verify')
   ON CONFLICT(request_id,customer_id,object_id) DO NOTHING`;
  }

  return requestId;
}

// Purge-time contract, executed INSIDE the caller's transaction: control rows
// exist, every one is done, no aux card_setup operation was created after the
// newest completion (closes the pending_period_end -> purge race), and the
// per-customer summary is verified. Provider work never happens here.
export async function prepareAndAssertPaymentCleanup(tx: any, userId: string): Promise<void> {
  const requests = (await tx.execute(
    sql`SELECT request_id FROM studio_account_deletion_requests WHERE user_id=${userId} FOR UPDATE`,
  )) as any[];
  if (!requests[0]) hold();
  const requestId = String(requests[0].request_id);
  const ids = await knownCustomers(tx, userId);
  for (const customerId of ids) {
    await tx.execute(sql`INSERT INTO studio_account_payment_cleanup(request_id,user_id,customer_id,object_id,kind,state,phase)
   VALUES(${requestId}::uuid,${userId},${customerId},${customerId},'customer','pending','verify')
   ON CONFLICT(request_id,customer_id,object_id) DO NOTHING`);
  }

  if (!ids.length) return;
  const controls = (await tx.execute(sql`SELECT customer_id,state,updated_at FROM studio_account_payment_cleanup
   WHERE request_id=${requestId}::uuid AND kind='customer'`)) as any[];
  const byId = new Map(controls.map((c) => [String(c.customer_id), c]));
  for (const customerId of ids) {
    const c = byId.get(customerId);
    if (!c || String(c.state) !== "done") hold();
    const summary = (await tx.execute(sql`SELECT state FROM studio_account_payment_cleanup
    WHERE request_id=${requestId}::uuid AND customer_id=${customerId} AND kind='summary' AND object_id='summary'`)) as any[];
    if (!summary[0] || String(summary[0].state) !== "verified") hold();
  }

  const newest = controls
    .filter((c) => String(c.state) === "done")
    .map((c) => new Date(c.updated_at).getTime())
    .reduce((a, b) => Math.max(a, b), 0);
  const lateAux =
    (await tx.execute(sql`SELECT 1 FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind='card_setup'
   AND created_at>${new Date(newest).toISOString()}::timestamptz LIMIT 1`)) as any[];
  // No timestamp slack: a card_setup aux operation created at or after the
  // newest completion means cleanup never saw it - fail closed, never guess.
  if (lateAux.length) hold();
}

// One page of a provider list, bounded. A malformed contract fails closed.
async function page(resource: any, params: any, cursor: string | null): Promise<{ data: any[]; next: string | null }> {
  const r = await resource.list({ ...params, limit: 100, ...(cursor ? { starting_after: cursor } : {}) }, {});
  if (!Array.isArray(r?.data) || typeof r.has_more !== "boolean") hold();
  if (r.has_more && !r.data.length) hold();
  return { data: r.data, next: r.has_more ? String(r.data[r.data.length - 1].id) : null };
}

async function customerPage(
  client: any,
  kind: "listPaymentMethods" | "listSources",
  customerId: string,
  cursor: string | null,
): Promise<{ data: any[]; next: string | null }> {
  const r = await client.customers[kind](customerId, { limit: 100, ...(cursor ? { starting_after: cursor } : {}) }, {});
  if (!Array.isArray(r?.data) || typeof r.has_more !== "boolean") hold();
  if (r.has_more && !r.data.length) hold();
  return { data: r.data, next: r.has_more ? String(r.data[r.data.length - 1].id) : null };
}

// Persist pass progress on the control row in its own short write.
async function saveControl(c: Control, patch: { phase?: string; cursor?: string | null; work?: any }): Promise<void> {
  await journal`UPDATE studio_account_payment_cleanup SET
   phase=COALESCE(${patch.phase ?? null},phase), cursor=${patch.cursor === undefined ? c.cursor : patch.cursor},
   work=COALESCE(${patch.work === undefined ? null : patch.work}::jsonb,work), updated_at=now()
   WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer'`;
  if (patch.phase) c.phase = patch.phase;
  if (patch.cursor !== undefined) c.cursor = patch.cursor;
  if (patch.work !== undefined) c.work = patch.work;
}

// Shared SetupIntent verification: terminal is closed; otherwise the intent
// must trace to exactly one expired app-owned setup session for this user.
async function closedIntent(
  intent: any,
  ctx: { work: any; mine: any[]; customerId: string; userId: string; lane: boolean; spend(): void; client: any },
): Promise<boolean> {
  const { work, mine, customerId, userId, lane, spend, client } = ctx;
  if (ref(intent.customer) !== customerId || intent.livemode !== lane) return false;
  if (terminal(intent)) return true;
  if (!["requires_payment_method", "requires_confirmation", "requires_action"].includes(String(intent.status)))
    return false;
  const checkout = work.sessions.filter((s: any) => s.setup_intent === String(intent.id));
  if (checkout.length !== 1) return false;
  const prior = checkout[0];
  if (prior.mode !== "setup" || prior.status !== "expired" || prior.userId !== userId || !prior.operationId)
    return false;
  const op = mine.find(
    (op) => String(op.id) === prior.operationId && (!op.provider_session_id || op.provider_session_id === prior.id),
  );
  // Only the app-owned setup operation is a deletion-cleanup subject. A
  // customer-bound object alone is not authority over arbitrary provider work.
  if (!op) return false;
  spend();
  const exact = await client.checkout.sessions.retrieve(String(prior.id), {}, {});
  return (
    exact.id === prior.id &&
    ref(exact.customer) === customerId &&
    exact.livemode === lane &&
    exact.mode === "setup" &&
    exact.status === "expired" &&
    exact.metadata?.userId === userId &&
    exact.metadata?.operationId === String(op.id) &&
    ref(exact.setup_intent) === String(intent.id)
  );
}

// One bounded pass over one claimed customer control row. Runs entirely
// OUTSIDE any deletion transaction; each verified result is journaled as it
// lands. Throws BillingError('delete_payment_cleanup_incomplete') for
// fail-closed safety gates; any other error is a transient provider outcome.
async function cleanupCustomerPass(c: Control, client: any, lane: boolean): Promise<void> {
  const requestId = String(c.request_id),
    userId = String(c.user_id),
    customerId = String(c.customer_id);
  let budget = PASS_BUDGET;
  const spend = () => {
    if (--budget < 0) throw new BudgetExhausted();
  };
  const aux = (await db.execute(
    sql`SELECT * FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind='card_setup'`,
  )) as any[];
  const auxFor = (op: any) => (op.provider_customer_id ?? op.payload?.customerId) === customerId;
  const mine = aux
    .filter((op) => !(op.state === "abandoned_unexposed" && !op.provider_customer_id && !op.payload?.customerId))
    .filter(auxFor);
  for (const op of mine) if (!(op.provider_customer_id ?? op.payload?.customerId)) hold();

  switch (c.phase) {
    case "verify": {
      const other =
        await db.execute(sql`SELECT 1 FROM studio_billing_customers WHERE user_id<>${userId} AND stripe_test_customer_id=${customerId}
   UNION ALL SELECT 1 FROM studio_billing_checkout_intents WHERE user_id<>${userId} AND stripe_customer_id=${customerId} LIMIT 1`);
      if ((other as any[]).length) hold();
      spend();
      const customer = await client.customers.retrieve(customerId, {}, {});
      if (
        customer?.id !== customerId ||
        customer.deleted === true ||
        customer.livemode !== lane ||
        customer.metadata?.userId !== userId
      )
        hold();
      await progress(requestId, userId, customerId, "summary", "summary", "verifying");
      // Non-terminal subscriptions, pending invoice items and open/draft
      // invoices gate cleanup; list scans paginate across passes via the cursor.
      const subs = await page(client.subscriptions, { customer: customerId, status: "all" }, c.cursor);
      spend();
      for (const sub of subs.data) {
        if (ref(sub.customer) !== customerId || sub.livemode !== lane) hold();
        if (!["canceled", "incomplete_expired"].includes(String(sub.status)))
          throw new RetryLater("subscription not terminal yet");
        const ended = Number(sub.ended_at);
        if (Number.isFinite(ended) && ended > 0 && ended * 1000 > Date.now())
          throw new RetryLater("subscription end not reached yet");
      }

      if (subs.next !== null) {
        await saveControl(c, { cursor: subs.next });
        return;
      }

      spend();
      const pendingItems = await client.invoiceItems.list({ customer: customerId, pending: true, limit: 1 }, {});
      if (!Array.isArray(pendingItems?.data) || pendingItems.has_more !== false || pendingItems.data.length) hold();
      for (const status of ["open", "draft"]) {
        spend();
        const invoices = await client.invoices.list({ customer: customerId, status, limit: 1 }, {});
        if (!Array.isArray(invoices?.data) || invoices.has_more !== false || invoices.data.length) hold();
      }

      await saveControl(c, { phase: "sessions", cursor: null });
      return;
    }
    case "sessions": {
      // Persist the setup-session set in the control row's work column so later
      // phases (closedIntent) never need the full list in memory.
      const work = c.work ?? { sessions: [] };
      if (!c.cursor && !work.sealed) {
        work.sessions = [];
      }

      const r = await page(client.checkout.sessions, { customer: customerId }, c.cursor);
      spend();
      for (const session of r.data) {
        if (ref(session.customer) !== customerId || session.livemode !== lane) hold();
        work.sessions.push({
          id: String(session.id),
          setup_intent: ref(session.setup_intent),
          mode: session.mode,
          status: session.status,
          userId: session.metadata?.userId ?? null,
          operationId: session.metadata?.operationId ?? null,
        });
      }

      if (r.next !== null) {
        await saveControl(c, { cursor: r.next, work });
        return;
      }

      // Persisted aux sessions may have exposed a secret: retrieve each exact
      // object; a list omission never tombstones it.
      for (const op of mine.filter((op) => op.provider_session_id)) {
        spend();
        const exact = await client.checkout.sessions.retrieve(String(op.provider_session_id), {}, {});
        if (
          exact.id !== op.provider_session_id ||
          ref(exact.customer) !== customerId ||
          exact.livemode !== lane ||
          exact.mode !== "setup" ||
          exact.metadata?.userId !== userId ||
          exact.metadata?.operationId !== String(op.id)
        )
          hold();
        const index = work.sessions.findIndex((s: any) => s.id === exact.id);
        if (index < 0) hold();
        work.sessions[index] = {
          id: String(exact.id),
          setup_intent: ref(exact.setup_intent),
          mode: exact.mode,
          status: exact.status,
          userId: exact.metadata?.userId ?? null,
          operationId: exact.metadata?.operationId ?? null,
        };
      }

      // Expire open app-owned setup sessions; verify the exact object after.
      for (let i = 0; i < work.sessions.length; i++) {
        const session = work.sessions[i];
        if (session.status !== "open") continue;
        if (
          session.mode !== "setup" ||
          session.userId !== userId ||
          !mine.some(
            (op) =>
              String(op.id) === session.operationId &&
              (!op.provider_session_id || op.provider_session_id === session.id),
          )
        )
          hold();
        await progress(requestId, userId, customerId, String(session.id), "setup_session", "pending");
        spend();
        const closed = await client.checkout.sessions.expire(
          String(session.id),
          {},
          { idempotencyKey: `studio-delete-setup:${requestId}:${session.id}` },
        );
        if (
          closed.id !== session.id ||
          closed.status !== "expired" ||
          ref(closed.customer) !== customerId ||
          closed.livemode !== lane
        )
          hold();
        spend();
        const verified = await client.checkout.sessions.retrieve(String(session.id), {}, {});
        if (
          verified.id !== session.id ||
          verified.status !== "expired" ||
          ref(verified.customer) !== customerId ||
          verified.livemode !== lane ||
          verified.mode !== "setup" ||
          verified.metadata?.userId !== userId ||
          verified.metadata?.operationId !== session.operationId
        )
          hold();
        work.sessions[i].status = "expired";
        await progress(requestId, userId, customerId, String(session.id), "setup_session", "done");
      }

      work.sealed = true;
      await saveControl(c, { phase: "intents", cursor: null, work });
      return;
    }
    case "intents": {
      const work = c.work;
      if (!work?.sealed) hold();
      if (!c.cursor) work.intentIds = [];
      const closed = async (intent: any) =>
        closedIntent(intent, { work, mine, customerId, userId, lane, spend, client });
      const r = await page(client.setupIntents, { customer: customerId }, c.cursor);
      spend();
      for (const listed of r.data) {
        spend();
        const intent = await client.setupIntents.retrieve(String(listed.id), {}, {});
        if (intent.id !== listed.id || !(await closed(intent))) hold();
        work.intentIds.push(String(intent.id));
      }

      if (r.next !== null) {
        await saveControl(c, { cursor: r.next, work });
        return;
      }

      // Aux reconciliation, in its own short transaction: classify each app
      // operation against the verified session set.
      for (const op of mine) {
        const known = work.sessions.filter(
          (s: any) => s.mode === "setup" && s.userId === userId && s.operationId === String(op.id),
        );
        if (!op.provider_session_id && known.length === 0) {
          await db.execute(
            sql`UPDATE studio_billing_auxiliary_operations SET state='abandoned_unexposed',payload=payload-'email',last_error='No checkout credential exposed; provider absence not asserted',updated_at=now() WHERE id=${String(op.id)}::uuid`,
          );
          continue;
        }

        if (known.length !== 1 || (op.provider_session_id && op.provider_session_id !== known[0].id)) hold();
        const setupId = known[0].setup_intent;
        if (setupId && !(c.work?.intentIds ?? []).includes(setupId)) hold();
        const unexposed = op.state === "abandoned_unexposed" || !op.provider_session_id;
        if (unexposed && known[0].status !== "expired") hold();
        await db.execute(
          sql`UPDATE studio_billing_auxiliary_operations SET state=${unexposed ? "abandoned_unexposed" : "done"},payload=payload-'email',provider_session_id=${String(known[0].id)},updated_at=now(),last_error=${unexposed ? "Unexposed checkout verified expired" : null} WHERE id=${String(op.id)}::uuid`,
        );
      }

      await saveControl(c, { phase: "methods", cursor: null });
      return;
    }
    case "methods": {
      // Previously planned detach may have succeeded before a lost response.
      // Verify each journaled pending object instead of inferring from absence.
      const old =
        await journal`SELECT object_id FROM studio_account_payment_cleanup WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND state='pending' AND kind='payment_method'`;
      for (const item of old) {
        spend();
        const method = await client.paymentMethods.retrieve(String(item.object_id), {}, {});
        if (method.id !== item.object_id || method.livemode !== lane) hold();
        if (ref(method.customer) === null)
          await progress(requestId, userId, customerId, String(item.object_id), "payment_method", "done");
        else if (ref(method.customer) !== customerId) hold();
      }

      const r = await customerPage(client, "listPaymentMethods", customerId, c.cursor);
      spend();
      for (const method of r.data) {
        if (!method?.id || ref(method.customer) !== customerId || method.livemode !== lane) hold();
        await progress(requestId, userId, customerId, String(method.id), "payment_method", "pending");
        spend();
        const detached = await client.paymentMethods.detach(
          String(method.id),
          {},
          { idempotencyKey: `studio-delete-pm:${requestId}:${method.id}` },
        );
        if (detached.id !== method.id || ref(detached.customer) !== null || detached.livemode !== lane) hold();
        await progress(requestId, userId, customerId, String(method.id), "payment_method", "done");
      }

      if (r.next !== null) {
        await saveControl(c, { cursor: r.next });
        return;
      }

      await saveControl(c, { phase: "sources", cursor: null });
      return;
    }
    case "sources": {
      const r = await customerPage(client, "listSources", customerId, c.cursor);
      spend();
      for (const source of r.data) {
        if (
          !source?.id ||
          !["card", "bank_account", "source"].includes(String(source.object)) ||
          ref(source.customer) !== customerId ||
          (typeof source.livemode === "boolean" && source.livemode !== lane)
        )
          hold();
        await progress(requestId, userId, customerId, String(source.id), "legacy_source", "pending");
        spend();
        const removed = await client.customers.deleteSource(
          customerId,
          String(source.id),
          {},
          { idempotencyKey: `studio-delete-source:${requestId}:${source.id}` },
        );
        if (removed.id !== source.id || !(removed.deleted === true || removed.status === "consumed")) hold();
        await progress(requestId, userId, customerId, String(source.id), "legacy_source", "done");
      }

      if (r.next !== null) {
        await saveControl(c, { cursor: r.next });
        return;
      }

      await saveControl(c, { phase: "final", cursor: null, work: { ...(c.work ?? {}), finalStage: "methods" } });
      return;
    }
    case "final": {
      // Final empty-list assertions paginate across passes like any other scan:
      // only a fully exhausted empty list proves removal.
      const work = c.work ?? { finalStage: "methods" };
      if (work.finalStage === "methods") {
        const r = await customerPage(client, "listPaymentMethods", customerId, c.cursor);
        spend();
        for (const m of r.data) hold();
        if (r.next !== null) {
          await saveControl(c, { cursor: r.next });
          return;
        }

        work.finalStage = "sources";
        await saveControl(c, { cursor: null, work });
        return;
      }

      if (work.finalStage === "sources") {
        const r = await customerPage(client, "listSources", customerId, c.cursor);
        spend();
        for (const s of r.data) hold();
        if (r.next !== null) {
          await saveControl(c, { cursor: r.next, work });
          return;
        }

        work.finalStage = "intents";
        await saveControl(c, { cursor: null, work });
        return;
      }

      // Recheck SetupIntent state after removals with the SAME closedIntent
      // verification as the intents phase. No app producer can create new setup
      // under the user/advisory lock and active confirmation/scheduled fence.
      const closed = async (intent: any) =>
        closedIntent(intent, { work, mine, customerId, userId, lane, spend, client });
      const r = await page(client.setupIntents, { customer: customerId }, c.cursor);
      spend();
      for (const listed of r.data) {
        spend();
        const intent = await client.setupIntents.retrieve(String(listed.id), {}, {});
        if (intent.id !== listed.id || !(await closed(intent))) hold();
      }

      if (r.next !== null) {
        await saveControl(c, { cursor: r.next, work });
        return;
      }

      // Legacy source lost-result reconciliation uses the final customer-bound
      // list; no absent source is claimed detached until that list is empty.
      await journal`UPDATE studio_account_payment_cleanup SET state='done',updated_at=now() WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='legacy_source' AND state='pending'`;
      await progress(requestId, userId, customerId, "summary", "summary", "verified");
      await journal`UPDATE studio_account_payment_cleanup SET state='done',lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
    WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer'`;
      return;
    }
    default:
      hold();
  }
}

class BudgetExhausted extends Error {}

// Cleanup started before the provider state it requires exists (e.g. a
// subscription that has not reached its terminal state yet). This is a
// not-yet, never a safety gate: the row stays pending and retries later
// without consuming its bounded attempt ladder.
class RetryLater extends Error {}

// Claim one due control row for this user (short write), run one bounded
// pass, and release the lease. Returns true when any work ran.
async function runOnePass(userId: string, client: any, lane: boolean): Promise<boolean> {
  const owner = randomUUID();
  const claimed =
    await journal`UPDATE studio_account_payment_cleanup SET lease_owner=${owner}::uuid,lease_expires_at=now()+interval '5 minutes',updated_at=now()
  WHERE (request_id,customer_id,object_id) IN (
   SELECT request_id,customer_id,object_id FROM studio_account_payment_cleanup
   WHERE user_id=${userId} AND kind='customer' AND state='pending'
     AND (lease_expires_at IS NULL OR lease_expires_at<=now())
     AND (next_attempt_at IS NULL OR next_attempt_at<=now())
   ORDER BY updated_at ASC LIMIT 1)
  RETURNING request_id,user_id,customer_id,state,phase,cursor,work,attempts,lease_owner`;
  if (!claimed[0]) return false;
  const c = claimed[0] as any as Control;
  try {
    await cleanupCustomerPass(c, client, lane);
    // Pass ended early only by budget; clear the lease so the next pass is due now.
    await journal`UPDATE studio_account_payment_cleanup SET lease_owner=NULL,lease_expires_at=NULL WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer' AND state='pending'`;
  } catch (error) {
    if (error instanceof BudgetExhausted) {
      await journal`UPDATE studio_account_payment_cleanup SET lease_owner=NULL,lease_expires_at=NULL WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer' AND state='pending'`;
    } else if (error instanceof RetryLater) {
      await journal`UPDATE studio_account_payment_cleanup SET lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=now()+interval '15 minutes',updated_at=now()
    WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer' AND state='pending'`;
    } else if (error instanceof BillingError) {
      // A fail-closed safety gate tripped: stop retrying and surface to the
      // operator with the durable reason. Never auto-delete past it.
      await journal`UPDATE studio_account_payment_cleanup SET state='stalled',lease_owner=NULL,lease_expires_at=NULL,last_error=${String(error.code)},updated_at=now()
    WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer'`;
    } else {
      // Transient provider outcome: bounded backoff, then a truthful stalled
      // state - never an endless retry and never a silent abandonment.
      await journal`UPDATE studio_account_payment_cleanup SET attempts=attempts+1,lease_owner=NULL,lease_expires_at=NULL,
     next_attempt_at=CASE WHEN attempts+1>=${MAX_ATTEMPTS} THEN NULL ELSE now()+(INTERVAL '1 minute'*least(power(2,attempts),60)) END,
     state=CASE WHEN attempts+1>=${MAX_ATTEMPTS} THEN 'stalled' ELSE state END,
     last_error=CASE WHEN attempts+1>=${MAX_ATTEMPTS} THEN 'provider outcome unresolved after 10 attempts' ELSE NULL END,
     updated_at=now()
    WHERE request_id=${c.request_id}::uuid AND customer_id=${c.customer_id} AND kind='customer' AND state='pending'`;
    }
  }

  return true;
}

// Run bounded passes for one user until all control rows are done or no due
// work remains (stalled/backoff rows wait for a later pass). Callers invoke
// this BEFORE the purge transaction; the purge transaction then asserts
// journal completeness and fails closed on any remainder.
export async function runPaymentCleanupForUser(
  userId: string,
  client: any,
  lane: boolean,
  maxPasses = 50,
): Promise<void> {
  if (!(await ensurePaymentCleanupControls(userId))) return;
  for (let i = 0; i < maxPasses; i++) {
    if (!(await runOnePass(userId, client, lane))) return;
  }
}

// Sweep entry: advance cleanup for every user with an active deletion
// request, one claimed customer pass each, so no user starves another.
export async function sweepAccountPaymentCleanup(deps: {
  getClient(): Promise<any>;
  expectedLivemode(): Promise<boolean> | boolean;
  contentReady?(userId: string): Promise<boolean>;
}): Promise<void> {
  const users = await journal`SELECT DISTINCT c.user_id FROM studio_account_payment_cleanup c
   JOIN studio_account_deletion_requests r ON r.user_id=c.user_id
   WHERE c.kind='customer' AND c.state='pending' AND (c.lease_expires_at IS NULL OR c.lease_expires_at<=now())
     AND (c.next_attempt_at IS NULL OR c.next_attempt_at<=now())
     AND r.state='pending_period_end' AND r.execute_after<=now()
     AND r.hold_code IS DISTINCT FROM 'delete_content_verification_required' LIMIT 5`;
  if (!users.length) return;
  const client = await deps.getClient();
  const lane = await deps.expectedLivemode();
  for (const u of users) {
    // Known-unready accounts (legacy content / shared OAuth client) never advance
    // cleanup, even before a hold_code is stored. Predicate is injected by the caller
    // (contentReadiness), so no import cycle. A failed check counts as not ready.
    if (deps.contentReady) {
      let ready = false;
      try {
        ready = await deps.contentReady(String(u.user_id));
      } catch {
        ready = false;
      }

      if (!ready) continue;
    }

    try {
      await runOnePass(String(u.user_id), client, lane);
    } catch {
      /* durable state is preserved; a later pass reconciles again */
    }
  }
}
