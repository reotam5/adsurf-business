// Durable recovery for the two pre-existing provider mutations that DEL fences.
// Every external POST has an intent committed first. Ambiguous outcomes retain
// admission holds; no unbounded replay after provider idempotency retention.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { BillingError } from "./errors.js";
import { assertAccountFinancialAdmission, lockAccountDeletionAdvisory } from "./account-deletion-fence.js";
import { boundedProvider } from "./provider-boundary.js";

type Deps = { getClient: () => Promise<any>; expectedLivemode: () => boolean | Promise<boolean> };

type Kind = "cancel" | "card_setup";

function uncertain(): never {
  throw new BillingError(
    "billing_operation_pending",
    "処理結果を確認中です。しばらくしてからもう一度お試しください。",
    409,
  );
}

function ref(v: any): string | null {
  return typeof v === "string" ? v : (v?.id ?? null);
}

async function ownerLock(tx: any, userId: string): Promise<void> {
  const users = (await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR NO KEY UPDATE`)) as any[];
  if (!users.length) uncertain();
  await lockAccountDeletionAdvisory(tx, userId);
}

async function customer(tx: any, userId: string): Promise<any> {
  const rows = (await tx.execute(
    sql`SELECT stripe_subscription_id,stripe_test_customer_id,plan_key,plan_current_period_end FROM studio_billing_customers WHERE user_id=${userId}`,
  )) as any[];
  return rows[0] ?? null;
}

// Re-entry resumes only the same logical operation. No second side effect is
// admitted while an old operation has an unknown or still-open provider result.
export async function startBillingAuxiliary(
  userId: string,
  kind: Kind,
  input: { email?: string | null; returnUrl?: string },
  deps: Deps,
): Promise<any> {
  const expected = await deps.expectedLivemode();
  const id = await db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const rows = (await tx.execute(
      sql`SELECT * FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind=${kind} AND state NOT IN ('done','abandoned_unexposed') FOR UPDATE`,
    )) as any[];
    if (rows.length) {
      const old = rows[0];
      if (rows.length !== 1 || old.kind !== kind || old.payload?.livemode !== expected) uncertain();
      if (kind !== "cancel" || Date.now() - new Date(old.created_at).getTime() < 23 * 60 * 60 * 1000)
        return String(old.id);
      // This entry is an authenticated explicit retry, never a sweep. A fresh
      // cancel intent may replace the old one only for the exact same binding.
      const current = await customer(tx, userId);
      if (
        current?.stripe_subscription_id !== old.payload?.subscriptionId ||
        current?.stripe_test_customer_id !== old.payload?.customerId
      )
        uncertain();
      await tx.execute(
        sql`UPDATE studio_billing_auxiliary_operations SET state='done',last_error='Superseded by explicit owner cancellation retry',updated_at=now() WHERE id=${String(old.id)}::uuid`,
      );
    }

    await assertAccountFinancialAdmission(tx, userId);
    if (kind === "card_setup") {
      const fence = (await tx.execute(
        sql`SELECT 1 FROM studio_account_deletion_requests WHERE user_id=${userId} AND confirmation_fence_until>now()`,
      )) as any[];
      if (fence.length) uncertain();
    }

    const c = await customer(tx, userId);
    if (kind === "cancel" && (!c?.stripe_subscription_id || !c?.stripe_test_customer_id))
      throw new BillingError("no_subscription", "有効なプランがありません。", 404);
    const id = randomUUID();
    const payload = {
      livemode: expected,
      customerId: c?.stripe_test_customer_id ?? null,
      subscriptionId: c?.stripe_subscription_id ?? null,
      planKey: c?.plan_key ?? null,
      periodEnd: c?.plan_current_period_end ? new Date(c.plan_current_period_end).toISOString() : null,
      ...(kind === "card_setup" ? { email: input.email ?? null, returnUrl: input.returnUrl } : {}),
    };
    await tx.execute(
      sql`INSERT INTO studio_billing_auxiliary_operations(id,user_id,kind,payload) VALUES(${id}::uuid,${userId},${kind},${JSON.stringify(payload)}::jsonb)`,
    );
    return id;
  });
  return resumeBillingAuxiliary(id, deps);
}

export async function resumeBillingAuxiliary(id: string, deps: Deps): Promise<any> {
  const expected = await deps.expectedLivemode();
  const client = boundedProvider(await deps.getClient());
  // Commit the session-attempt boundary before any provider IO. The old value
  // tells this invocation whether any earlier session POST can be ambiguous.
  const prior = await db.transaction(async (tx) => {
    const rows = (await tx.execute(
      sql`SELECT user_id FROM studio_billing_auxiliary_operations WHERE id=${id}::uuid`,
    )) as any[];
    if (!rows[0]) uncertain();
    await ownerLock(tx, String(rows[0].user_id));
    const old = (await tx.execute(
      sql`SELECT session_post_started FROM studio_billing_auxiliary_operations WHERE id=${id}::uuid FOR UPDATE`,
    )) as any[];
    await tx.execute(
      sql`UPDATE studio_billing_auxiliary_operations SET session_post_started=true WHERE id=${id}::uuid`,
    );
    return old[0]?.session_post_started === true;
  });
  try {
    return await db.transaction(async (tx) => {
      const ids = (await tx.execute(
        sql`SELECT user_id FROM studio_billing_auxiliary_operations WHERE id=${id}::uuid`,
      )) as any[];
      if (!ids[0]) uncertain();
      const userId = String(ids[0].user_id);
      await ownerLock(tx, userId);
      const rows = (await tx.execute(
        sql`SELECT * FROM studio_billing_auxiliary_operations WHERE id=${id}::uuid FOR UPDATE`,
      )) as any[];
      const row = rows[0],
        p = row?.payload;
      if (!row || !p || p.livemode !== expected) uncertain();
      if (row.state === "abandoned_unexposed") return { done: true };
      if (row.state === "done") {
        if (row.kind === "cancel") {
          const current = await customer(tx, userId);
          return {
            subscription: {
              planKey: p.planKey ?? null,
              cancelAtPeriodEnd: true,
              activeUntil: p.periodEnd ? new Date(p.periodEnd) : null,
            },
          };
        }

        return { done: true };
      }

      const del = (await tx.execute(
        sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${userId}`,
      )) as any[];
      if (del[0] && !["prepared"].includes(String(del[0].state))) uncertain();
      const c = await customer(tx, userId);
      const sameCustomer = (c?.stripe_test_customer_id ?? null) === (row.provider_customer_id ?? p.customerId);
      const closeSetup = row.close_requested === true || (row.kind === "card_setup" && !sameCustomer);
      const mayPost = Date.now() - new Date(row.created_at).getTime() < 23 * 60 * 60 * 1000;
      if (row.kind === "cancel") {
        // Verify the operation's original provider identity even if local binding
        // changed. A verified terminal/cancelled old subscription resolves the op,
        // but must not overwrite a replacement local subscription.
        let sub = await client.subscriptions.retrieve(p.subscriptionId, {}, {});
        const valid = (s: any) =>
          s?.id === p.subscriptionId && ref(s.customer) === p.customerId && s.livemode === expected;
        if (!valid(sub)) uncertain();
        const terminal = (s: any) => ["canceled", "incomplete_expired"].includes(String(s.status));
        if (!terminal(sub) && sub.cancel_at_period_end !== true) {
          if (!mayPost) uncertain();
          sub = await client.subscriptions.update(
            p.subscriptionId,
            { cancel_at_period_end: true },
            { idempotencyKey: `studio-aux-cancel:${id}` },
          );
        }

        if (!valid(sub) || (!terminal(sub) && sub.cancel_at_period_end !== true)) uncertain();
        await tx.execute(
          sql`UPDATE studio_billing_customers SET cancel_at_period_end=true,updated_at=now() WHERE user_id=${userId} AND stripe_subscription_id=${p.subscriptionId}`,
        );
        await tx.execute(
          sql`UPDATE studio_billing_auxiliary_operations SET state='done',updated_at=now(),last_error=NULL WHERE id=${id}::uuid`,
        );
        return {
          subscription: {
            planKey: p.planKey ?? null,
            cancelAtPeriodEnd: true,
            activeUntil: p.periodEnd ? new Date(p.periodEnd) : null,
          },
        };
      }

      if (row.kind !== "card_setup") uncertain();
      let customerId = row.provider_customer_id ?? p.customerId;
      if (!customerId) {
        if (!mayPost) {
          const result = await client.customers.search({ query: `metadata['operationId']:'${id}'`, limit: 2 }, {});
          if (result?.has_more !== false || !Array.isArray(result.data) || result.data.length !== 1) uncertain();
          const found = result.data[0];
          if (found.metadata?.operationId !== id || found.metadata?.userId !== userId || found.livemode !== expected)
            uncertain();
          if (!found) uncertain();
          customerId = String(found.id);
        }

        const created = customerId
          ? null
          : await client.customers.create(
              { ...(p.email ? { email: p.email } : {}), metadata: { userId, operationId: id } },
              { idempotencyKey: `studio-aux-customer:${id}` },
            );
        if (created) {
          if (
            !created.id ||
            created.livemode !== expected ||
            created.metadata?.userId !== userId ||
            created.metadata?.operationId !== id
          )
            uncertain();
          customerId = String(created.id);
        }

        // These writes share the retryable operation transaction. A rollback leaves
        // the committed intent; the same POST key recovers the exact provider object.
        await tx.execute(
          sql`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id) VALUES(${userId},${customerId}) ON CONFLICT(user_id) DO UPDATE SET stripe_test_customer_id=EXCLUDED.stripe_test_customer_id,updated_at=now() WHERE studio_billing_customers.stripe_test_customer_id IS NULL`,
        );
        await tx.execute(
          sql`UPDATE studio_billing_auxiliary_operations SET provider_customer_id=${customerId},updated_at=now() WHERE id=${id}::uuid`,
        );
      }

      const nowCurrent = await customer(tx, userId);
      if (!prior && !row.provider_session_id && nowCurrent?.stripe_test_customer_id !== customerId) {
        await tx.execute(
          sql`UPDATE studio_billing_auxiliary_operations SET state='done',provider_customer_id=${customerId},last_error='Customer binding changed before session creation',updated_at=now() WHERE id=${id}::uuid`,
        );
        return { done: true };
      }

      let session = row.provider_session_id
        ? await client.checkout.sessions.retrieve(row.provider_session_id, {}, {})
        : null;
      if (!session && !mayPost) {
        session = await findOwnedProviderObject(
          client.checkout.sessions,
          { customer: customerId, created: { gte: Math.floor(new Date(row.created_at).getTime() / 1000) } },
          id,
          userId,
          expected,
        );
        if (!session) uncertain();
      }

      if (!session) {
        session = await client.checkout.sessions.create(
          {
            mode: "setup",
            ui_mode: "embedded",
            currency: "usd",
            locale: "ja",
            customer: customerId,
            return_url: p.returnUrl,
            metadata: { userId, source: "card-setup", operationId: id },
            managed_payments: { enabled: false },
          },
          { idempotencyKey: `studio-aux-cardsetup:${id}` },
        );
      }

      if (
        !session?.id ||
        session.mode !== "setup" ||
        session.livemode !== expected ||
        ref(session.customer) !== customerId ||
        session.metadata?.operationId !== id ||
        session.metadata?.userId !== userId
      )
        uncertain();
      if (!["open", "complete", "expired"].includes(String(session.status))) uncertain();
      if (closeSetup && session.status === "open") {
        // Explicit delete intent, or a stale customer binding, closes ONLY the
        // owned free setup. Expire is safe to reconcile by retrieving the same id.
        session = await client.checkout.sessions.expire(
          String(session.id),
          {},
          { idempotencyKey: `studio-aux-expire:${id}` },
        );
        if (
          session?.status !== "expired" ||
          ref(session.customer) !== customerId ||
          session.metadata?.operationId !== id ||
          session.livemode !== expected
        )
          uncertain();
      }

      let setupTerminal = session.status === "expired";
      if (session.status === "complete") {
        const setupId = ref(session.setup_intent);
        if (!setupId) uncertain();
        const setup = await client.setupIntents.retrieve(setupId, {}, {});
        if (setup.id !== setupId || ref(setup.customer) !== customerId || setup.livemode !== expected) uncertain();
        setupTerminal = ["succeeded", "canceled"].includes(String(setup.status));
      }

      const state = setupTerminal ? "done" : "open";
      await tx.execute(
        sql`UPDATE studio_billing_auxiliary_operations SET payload=CASE WHEN ${state}='done' THEN payload-'email' ELSE payload END,state=${state},provider_customer_id=${customerId},provider_session_id=${String(session.id)},updated_at=now(),last_error=NULL WHERE id=${id}::uuid`,
      );
      // client_secret is returned only to the authenticated owner, never stored in
      // operation payload/logs. Open provider sessions block deletion until terminal.
      if (state === "done" || closeSetup) return { done: true };
      return {
        checkout: { id: session.id, url: session.url ?? null, clientSecret: session.client_secret ?? null },
        done: false,
      };
    });
  } catch (error) {
    // A failed transaction cannot erase its pre-committed recovery intent. After
    // 23h no create/update replay is attempted without a provider object to read.
    await db.execute(sql`UPDATE studio_billing_auxiliary_operations SET last_error='Provider result requires verification',updated_at=now(),
   state=CASE WHEN created_at<now()-interval '23 hours' AND provider_session_id IS NULL THEN 'needs_review' ELSE state END
   WHERE id=${id}::uuid AND state NOT IN ('done','abandoned_unexposed')`);
    throw error;
  }
}

async function findOwnedProviderObject(
  resource: any,
  params: any,
  id: string,
  userId: string,
  lane: boolean,
): Promise<any> {
  let after: string | undefined;
  let found: any = null;
  for (let page = 0; page < 2; page++) {
    const result = await resource.list({ ...params, limit: 100, ...(after ? { starting_after: after } : {}) }, {});
    if (!Array.isArray(result?.data) || typeof result.has_more !== "boolean") uncertain();
    for (const object of result.data) {
      if (object.metadata?.operationId === id && object.metadata?.userId === userId) {
        if (found || object.livemode !== lane) uncertain();
        found = object;
      }
    }

    if (!result.has_more) return found;
    if (!result.data.length) uncertain();
    after = String(result.data[result.data.length - 1].id);
  }

  // Never infer missing/unique from a truncated list.
  uncertain();
}

// Closing is authorized only by an exact authenticated deletion receipt. Its
// durable bit survives a provider timeout; it never authorizes account purge.
export async function closeSetupForDeletion(userId: string, receiptHash: string, deps: Deps): Promise<void> {
  const ids = await db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const requests = (await tx.execute(
      sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${userId} AND confirm_token_hash=${receiptHash} FOR UPDATE`,
    )) as any[];
    if (requests[0]?.state !== "prepared") uncertain();
    return (await tx.execute(
      sql`UPDATE studio_billing_auxiliary_operations SET close_requested=true,updated_at=now() WHERE user_id=${userId} AND kind='card_setup' AND state<>'done' RETURNING id`,
    )) as any[];
  });
  for (const op of ids) await resumeBillingAuxiliary(String(op.id), deps);
}

export async function sweepBillingAuxiliary(deps: Deps): Promise<void> {
  const rows = (await db.execute(
    sql`SELECT id FROM studio_billing_auxiliary_operations WHERE state IN ('pending','open','needs_review') ORDER BY updated_at LIMIT 5`,
  )) as any[];
  for (const r of rows) {
    try {
      await resumeBillingAuxiliary(String(r.id), deps);
    } catch {
      /* durable hold; no guessed success */
    }
  }
}

// Webhook completion is read-and-record only. It may arrive after scheduling
// or after a scrub; it never creates a provider object, charges or grants.
export async function reconcileOwnedSetupCompletion(client: any, event: any, lane: boolean): Promise<boolean> {
  const input = event.data.object,
    operationId = input.metadata?.operationId;
  if (typeof operationId !== "string" || !/^[a-f0-9-]{36}$/i.test(operationId)) return false;
  const ops = (await db.execute(
    sql`SELECT * FROM studio_billing_auxiliary_operations WHERE id=${operationId}::uuid AND kind='card_setup'`,
  )) as any[];
  const op = ops[0];
  if (!op) return false;
  const userId = String(op.user_id);
  const session = await client.checkout.sessions.retrieve(String(input.id), {}, {});
  if (
    session.mode !== "setup" ||
    session.livemode !== lane ||
    session.metadata?.operationId !== operationId ||
    session.metadata?.userId !== userId
  )
    uncertain();
  const customerId = ref(session.customer);
  if (!customerId) uncertain();
  const pinned = op.provider_customer_id ?? op.payload?.customerId;
  if (pinned && pinned !== customerId) uncertain();
  if (!pinned) {
    const customer = await client.customers.retrieve(customerId, {}, {});
    if (
      customer.id !== customerId ||
      customer.deleted ||
      customer.livemode !== lane ||
      customer.metadata?.userId !== userId ||
      customer.metadata?.operationId !== operationId
    )
      uncertain();
  }

  const setupId = ref(session.setup_intent);
  if (!setupId) uncertain();
  const setup = await client.setupIntents.retrieve(setupId, {}, {});
  if (setup.id !== setupId || ref(setup.customer) !== customerId || setup.livemode !== lane) uncertain();
  const terminal = ["succeeded", "canceled"].includes(String(setup.status));
  await db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const live = (await tx.execute(
      sql`SELECT * FROM studio_billing_auxiliary_operations WHERE id=${operationId}::uuid FOR UPDATE`,
    )) as any[];
    if (live[0]?.state === "abandoned_unexposed") uncertain();
    if (
      !live[0] ||
      live[0].user_id !== userId ||
      (live[0].provider_session_id && live[0].provider_session_id !== session.id)
    )
      uncertain();
    const del = (await tx.execute(
      sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${userId}`,
    )) as any[];
    // A done account is never rebound. Its provider identifiers remain only
    // in financial/audit records; a late webhook cannot restore credentials.
    if (del[0]?.state !== "done")
      await tx.execute(sql`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id) VALUES(${userId},${customerId})
   ON CONFLICT(user_id) DO UPDATE SET stripe_test_customer_id=EXCLUDED.stripe_test_customer_id WHERE studio_billing_customers.stripe_test_customer_id IS NULL`);
    await tx.execute(sql`UPDATE studio_billing_auxiliary_operations SET provider_customer_id=${customerId},provider_session_id=${String(session.id)},
   state=CASE WHEN state='done' OR ${terminal} THEN 'done' ELSE 'open' END,
   payload=CASE WHEN ${terminal} OR ${del[0]?.state === "done"} THEN payload-'email' ELSE payload END,updated_at=now() WHERE id=${operationId}::uuid`);
  });
  return true;
}
