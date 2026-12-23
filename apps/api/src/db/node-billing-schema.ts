// Node-studio revamp billing schema. Additive only; legacy db/schema.ts untouched.
// All tables studio_ prefixed per lead contract; no collision with legacy credit_ledger.
// Legacy balances are NOT migrated or revalued here - separate ledger for the revamp.
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./schema.js";

// Pre-execution cost estimate. Never holds or moves credits (Reo 2026-11-02: no reservations).
export const studioBillingQuotes = pgTable(
  "studio_billing_quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    workflowId: text("workflow_id"),
    nodeId: text("node_id"),
    modelId: text("model_id"),
    kieCredits: integer("kie_credits").notNull(),
    credits: integer("credits").notNull(), // ceil(kieCredits / 5), min 1
    parametersHash: text("parameters_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("studio_billing_quotes_user_idx").on(t.userId)],
);

// Execution ticket between quote and settlement. NO deduction or hold at authorize time.
export const studioBillingTickets = pgTable(
  "studio_billing_tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => studioBillingQuotes.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull().default("open"), // open | settled | refunded | pending_usage | cancelled
    providerRunId: text("provider_run_id"),
    creditsCharged: integer("credits_charged"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    settledAt: timestamp("settled_at"),
  },
  (t) => [
    index("studio_billing_tickets_user_idx").on(t.userId),
    uniqueIndex("studio_billing_tickets_provider_run_idx").on(t.providerRunId),
  ],
);

// Append-only credit ledger. No UPDATE/DELETE; corrections are reversal entries.
// idempotencyKey UNIQUE is the double-spend/double-grant guard.
export const studioBillingLedger = pgTable(
  "studio_billing_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    entryType: text("entry_type").notNull(),
    // grant_signup_bonus | grant_plan_monthly | purchase_pack
    // debit_generation | refund_generation | debit_workflow_purchase | adjustment_manual
    amount: integer("amount").notNull(), // signed credits
    lot: text("lot").notNull(), // signup_bonus | pack | plan
    refType: text("ref_type"), // generation | stripe_event | pack_purchase | plan_cycle | workflow_purchase | reversal
    refId: text("ref_id"),
    reversalOf: uuid("reversal_of"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("studio_billing_ledger_user_idx").on(t.userId)],
);

// Materialized per-lot balances. Mutated only inside the ledger transaction,
// serialized by a FOR UPDATE lock on the user row (same convention as legacy code).
// Total balance may go negative only through actual-usage generation charges.
export const studioBillingLots = pgTable(
  "studio_billing_lots",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    lot: text("lot").notNull(), // signup_bonus | pack | plan
    balance: integer("balance").notNull().default(0),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("studio_billing_lots_user_lot_idx").on(t.userId, t.lot)],
);

// Stripe webhook replay guard. outcome records processed vs skipped (permanent reject) with
// the reason in detail, so skipped events stay visible for manual reconcile (never auto-grant).
export const studioBillingStripeEvents = pgTable("studio_billing_stripe_events", {
  eventId: text("event_id").primaryKey(),
  type: text("type").notNull(),
  livemode: boolean("livemode").notNull().default(false),
  outcome: text("outcome").notNull().default("processed"), // processed | skipped
  detail: text("detail"),
  processedAt: timestamp("processed_at").notNull().defaultNow(),
});

// Durable pending webhook events (application-owned reconciliation, RDY review 2026-11-08):
// an invoice.paid that arrives BEFORE its owned checkout association commits (commit-ordering
// race) is recorded here with the signature-verified payload and ACKed, so reconciliation no
// longer depends on Stripe redelivery. Replayed only by the app when the association lands
// (checkout.session.completed) or a later same-subscription invoice succeeds. A pending row
// never grants by itself: replay re-runs the full onInvoicePaid binding checks.
export const studioBillingPendingEvents = pgTable(
  "studio_billing_pending_events",
  {
    eventId: text("event_id").primaryKey(),
    type: text("type").notNull(),
    subscriptionId: text("subscription_id").notNull(),
    payload: jsonb("payload").notNull(), // the signature-verified Stripe event (audit + replay)
    state: text("state").notNull().default("pending"), // pending | replaying | replayed | rejected
    detail: text("detail"),
    eventCreated: timestamp("event_created").notNull(),
    recordedAt: timestamp("recorded_at").notNull().defaultNow(),
    claimedAt: timestamp("claimed_at"), // replay lease; stale claims are reclaimable (crash recovery)
    resolvedAt: timestamp("resolved_at"),
  },
  (t) => [index("studio_billing_pending_events_sub_state_idx").on(t.subscriptionId, t.state)],
);

// Stripe customer + subscription state per user (test mode only on staging).
export const studioBillingCustomers = pgTable("studio_billing_customers", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  stripeTestCustomerId: text("stripe_test_customer_id"),
  planKey: text("plan_key"), // plan_intro | plan_mid | plan_pro | null
  stripeSubscriptionId: text("stripe_subscription_id"),
  planCurrentPeriodEnd: timestamp("plan_current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  // Set when an invoice.paid arrived but plan credit policy is UNCONFIRMED: grant held, reconcile after user decision.
  planGrantPending: boolean("plan_grant_pending").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Checkout intents this server created, persisted BEFORE any external Stripe call so a DB
// rollback can never orphan an unrecorded paid session. Webhook grants only against owned
// intents; the plan subscription association (customer+price+subscription) is persisted here
// at checkout.session.completed and required by invoice.paid before any benefit.
export const studioBillingCheckoutIntents = pgTable(
  "studio_billing_checkout_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: text("session_id").unique(), // null until the Stripe session exists
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    itemKey: text("item_key").notNull(),
    kind: text("kind").notNull(), // pack | plan
    status: text("status").notNull().default("pending"), // pending | completed | expired | failed
    stripeCustomerId: text("stripe_customer_id"),
    stripePriceId: text("stripe_price_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("studio_checkout_intents_user_idx").on(t.userId)],
);

// EST automatic recovery attempts. Money facts are IMMUTABLE after creation (amount, currency,
// rate snapshot, covered credits + debt refs): retries reuse the same row keyed by idempotency_key
// and stripe_payment_intent_id, so a retry can never reprice or double-charge, and purchase/grant
// offsets are reconciled at settlement against the recorded covered debt only.
export const studioBillingRecoveryAttempts = pgTable(
  "studio_billing_recovery_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull().default("pending"), // pending | succeeded | failed | superseded
    amountJpy: integer("amount_jpy").notNull(),
    currency: text("currency").notNull().default("JPY"),
    rateNumerator: integer("rate_numerator").notNull(), // exact rational JPY-per-credit snapshot
    rateDenominator: integer("rate_denominator").notNull(),
    coveredCredits: integer("covered_credits").notNull(),
    coveredDebtRefs: jsonb("covered_debt_refs").notNull(),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    failureCode: text("failure_code"),
    failureDetail: text("failure_detail"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("studio_recovery_attempts_user_idx").on(t.userId)],
);

// Paid workflow entitlement + sale record. Owned by payments; backend reads via hasWorkflowPurchase.
// Money stored in tenths of yen (priceCredits * 56 = creator share) so no rounding policy is baked in;
// rounding/floor/minimum are UNSET until the user decides, and payouts stay disabled on staging.
export const studioWorkflowPurchases = pgTable(
  "studio_workflow_purchases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workflowId: text("workflow_id").notNull(),
    buyerId: text("buyer_id")
      .notNull()
      .references(() => users.id),
    sellerId: text("seller_id")
      .notNull()
      .references(() => users.id),
    priceCredits: integer("price_credits").notNull(),
    earningTenthsJpy: integer("earning_tenths_jpy").notNull(), // priceCredits * 56 (7 JPY * 0.8, exact)
    platformTenthsJpy: integer("platform_tenths_jpy").notNull(), // priceCredits * 14
    idempotencyKey: text("idempotency_key").notNull().unique(), // wf:<buyerId>:<workflowId>
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("studio_purchases_workflow_idx").on(t.workflowId), index("studio_purchases_buyer_idx").on(t.buyerId)],
);

// Creator usage-reward accrual (rate/policy: node-billing/creator-rewards.ts). One row
// per settled ticket (ticketId UNIQUE = exactly-once). Refunded tickets are excluded at
// read time via the join, so any refund path reverses the reward automatically.
export const studioCreatorUsageRewards = pgTable(
  "studio_creator_usage_rewards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creatorId: text("creator_id")
      .notNull()
      .references(() => users.id),
    ticketId: uuid("ticket_id").notNull().unique(),
    workflowId: uuid("workflow_id").notNull(), // the ORIGINAL workflow the usage is attributed to
    creditsCharged: integer("credits_charged").notNull(),
    amountUsdMicros: bigint("amount_usd_micros", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("studio_usage_rewards_creator_idx").on(t.creatorId)],
);

// Creator cash ledger (real JPY, separate from credits per PRD 6.5). Append-only. Tenths of yen.
export const studioCreatorEarningsLedger = pgTable(
  "studio_creator_earnings_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creatorId: text("creator_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    entryType: text("entry_type").notNull(), // sale | payout | adjustment
    amountTenthsJpy: integer("amount_tenths_jpy").notNull(), // signed
    purchaseId: uuid("purchase_id"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("studio_creator_earnings_creator_idx").on(t.creatorId)],
);

export const studioCreatorBalances = pgTable("studio_creator_balances", {
  creatorId: text("creator_id")
    .primaryKey()
    .references(() => users.id),
  balanceTenthsJpy: integer("balance_tenths_jpy").notNull().default(0),
  stripeConnectAccountId: text("stripe_connect_account_id"),
  connectDetailsSubmitted: boolean("connect_details_submitted").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---- Real-money workflow checkout (studio_money_*; see node-billing/money-migration.sql) ----
// Orders + payment events mirror money-marketplace.ts (raw-SQL core). Entitlements are the
// access grant; the grant is held (paid_reconcile) until purchased-version policy is confirmed.
export const studioMoneyOrders = pgTable(
  "studio_money_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    buyerId: text("buyer_id")
      .notNull()
      .references(() => users.id),
    workflowId: uuid("workflow_id").notNull(),
    sellerId: text("seller_id")
      .notNull()
      .references(() => users.id),
    workflowVersion: integer("workflow_version").notNull(),
    workflowTitleSnapshot: text("workflow_title_snapshot").notNull(),
    sellerReferenceSnapshot: text("seller_reference_snapshot").notNull(),
    priceBasisVersion: text("price_basis_version").notNull(),
    priceMinor: integer("price_minor").notNull(),
    currency: text("currency").notNull(),
    currencyExponent: integer("currency_exponent").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("pending"),
    providerPaymentId: text("provider_payment_id"),
    providerCheckoutSessionId: text("provider_checkout_session_id"),
    // Publication seam (lead's immutable published snapshot): what the buyer actually
    // purchased. NULL on legacy/pre-seam orders. Fingerprint binding makes a changed
    // publication a checkout-binding mismatch, never a silent swap.
    listingId: uuid("listing_id"),
    publishedVersion: integer("published_version"),
    publishedFingerprint: text("published_fingerprint"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("studio_money_orders_buyer_key_idx").on(t.buyerId, t.idempotencyKey),
    index("studio_money_orders_workflow_idx").on(t.workflowId),
  ],
);

export const studioMoneyPaymentEvents = pgTable("studio_money_payment_events", {
  providerEventId: text("provider_event_id").primaryKey(),
  orderId: uuid("order_id"),
  eventType: text("event_type").notNull(),
  signatureVerified: boolean("signature_verified").notNull(),
  payloadSha256: text("payload_sha256").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull(),
  currencyExponent: integer("currency_exponent").notNull(),
  providerPaymentId: text("provider_payment_id").notNull(),
  reconciliationReason: text("reconciliation_reason"),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const studioMoneyEntitlements = pgTable(
  "studio_money_entitlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    buyerId: text("buyer_id")
      .notNull()
      .references(() => users.id),
    workflowId: uuid("workflow_id").notNull(),
    orderId: uuid("order_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("studio_money_entitlements_unique_buyer").on(t.buyerId, t.workflowId),
    index("studio_money_entitlements_workflow_idx").on(t.workflowId),
  ],
);

// DCA creator cash accrual (owner-settled 80/20 cash, separate from credit balances).
// Exact tenths of a yen; no rounding decision (payout rounding/minimum unset).
export const studioCreatorCashLedger = pgTable("studio_creator_cash_ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  creatorId: text("creator_id")
    .notNull()
    .references(() => users.id),
  orderId: uuid("order_id").notNull().unique(), // exactly-once accrual per money order
  workflowId: uuid("workflow_id").notNull(),
  grossMinor: integer("gross_minor").notNull(),
  creatorTenths: integer("creator_tenths").notNull(),
  operatorTenths: integer("operator_tenths").notNull(),
  currency: text("currency").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Owner refund policy (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G 2026-11-05):
  // an owner-processed refund debits the seller. Set by the idempotent refund applier in
  // node-billing/refund.ts; held/withdrawable sums exclude rows where this is set.
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
});

// Owner-processed full refunds (management view). Durable intent BEFORE any merchant
// call; status machine in node-billing/refund.ts. One refund per order.
export const studioMoneyRefundAttempts = pgTable(
  "studio_money_refund_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").notNull().unique(), // one full refund per order, ever
    attemptCount: integer("attempt_count").notNull().default(0), // merchant create calls; ordinal only advances after a DEFINITIVE failure
    idempotencyKey: text("idempotency_key"), // stored merchant key: unknown-outcome retries reuse it verbatim (never double refund)
    status: text("status").notNull().default("initiated"), // initiated | pending_unknown | merchant_succeeded | completed | failed
    providerRefundId: text("provider_refund_id"),
    failureReason: text("failure_reason"),
    createdBy: text("created_by").notNull(), // admin user id (owner policy: owner decides refunds)
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("studio_money_refund_attempts_creator_idx").on(t.createdBy)],
);

// USD gross reward payout, verified sending fee and net. No JPY balance conversion.
export const studioCreatorPayouts = pgTable("studio_creator_payouts", {
  id: uuid("id").primaryKey().defaultRandom(),
  creatorId: text("creator_id").notNull(),
  grossUsdMicros: bigint("gross_usd_micros", { mode: "number" }).notNull(),
  sendingFeeUsdMicros: bigint("sending_fee_usd_micros", { mode: "number" }),
  netUsdMicros: bigint("net_usd_micros", { mode: "number" }),
  residualUsdMicros: bigint("residual_usd_micros", { mode: "number" }),
  feeCollection: text("fee_collection"),
  feeReference: text("fee_reference"),
  feeQuoteExpiresAt: timestamp("fee_quote_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("pending_commit"),
  stripeConnectAccountId: text("stripe_connect_account_id"),
  stripeTransferId: text("stripe_transfer_id"),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  committedBy: text("committed_by"),
  committedAt: timestamp("committed_at"),
  transferAmountMinor: integer("transfer_amount_minor"),
  transferCurrency: text("transfer_currency"),
  failureCode: text("failure_code"),
  failureDetail: text("failure_detail"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
