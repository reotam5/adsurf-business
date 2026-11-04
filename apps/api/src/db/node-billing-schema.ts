// Node-studio revamp billing schema. Additive only; legacy db/schema.ts untouched.
// All tables studio_ prefixed per lead contract; no collision with legacy credit_ledger.
// Legacy balances are NOT migrated or revalued here - separate ledger for the revamp.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./schema.js";

// Pre-execution cost estimate. Never holds or moves credits (Reo 2026-11-02: no reservations).
export const studioBillingQuotes = pgTable("studio_billing_quotes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id),
  workflowId: text("workflow_id"),
  nodeId: text("node_id"),
  modelId: text("model_id"),
  kieCredits: integer("kie_credits").notNull(),
  credits: integer("credits").notNull(), // ceil(kieCredits / 5), min 1
  parametersHash: text("parameters_hash"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("studio_billing_quotes_user_idx").on(t.userId)]);

// Execution ticket between quote and settlement. NO deduction or hold at authorize time.
export const studioBillingTickets = pgTable("studio_billing_tickets", {
  id: uuid("id").primaryKey().defaultRandom(),
  quoteId: uuid("quote_id").notNull().references(() => studioBillingQuotes.id),
  userId: text("user_id").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  status: text("status").notNull().default("open"), // open | settled | refunded | pending_usage | cancelled
  providerRunId: text("provider_run_id"),
  creditsCharged: integer("credits_charged"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  settledAt: timestamp("settled_at"),
}, (t) => [index("studio_billing_tickets_user_idx").on(t.userId), uniqueIndex("studio_billing_tickets_provider_run_idx").on(t.providerRunId)]);

// Append-only credit ledger. No UPDATE/DELETE; corrections are reversal entries.
// idempotencyKey UNIQUE is the double-spend/double-grant guard.
export const studioBillingLedger = pgTable("studio_billing_ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id),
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
}, (t) => [index("studio_billing_ledger_user_idx").on(t.userId)]);

// Materialized per-lot balances. Mutated only inside the ledger transaction,
// serialized by a FOR UPDATE lock on the user row (same convention as legacy code).
// Total balance may go negative only through actual-usage generation charges.
export const studioBillingLots = pgTable("studio_billing_lots", {
  userId: text("user_id").notNull().references(() => users.id),
  lot: text("lot").notNull(), // signup_bonus | pack | plan
  balance: integer("balance").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("studio_billing_lots_user_lot_idx").on(t.userId, t.lot)]);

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

// Stripe customer + subscription state per user (test mode only on staging).
export const studioBillingCustomers = pgTable("studio_billing_customers", {
  userId: text("user_id").primaryKey().references(() => users.id),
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
export const studioBillingCheckoutIntents = pgTable("studio_billing_checkout_intents", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: text("session_id").unique(), // null until the Stripe session exists
  userId: text("user_id").notNull().references(() => users.id),
  itemKey: text("item_key").notNull(),
  kind: text("kind").notNull(), // pack | plan
  status: text("status").notNull().default("pending"), // pending | completed | expired | failed
  stripeCustomerId: text("stripe_customer_id"),
  stripePriceId: text("stripe_price_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [index("studio_checkout_intents_user_idx").on(t.userId)]);

// Paid workflow entitlement + sale record. Owned by payments; backend reads via hasWorkflowPurchase.
// Money stored in tenths of yen (priceCredits * 56 = creator share) so no rounding policy is baked in;
// rounding/floor/minimum are UNSET until the user decides, and payouts stay disabled on staging.
export const studioWorkflowPurchases = pgTable("studio_workflow_purchases", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: text("workflow_id").notNull(),
  buyerId: text("buyer_id").notNull().references(() => users.id),
  sellerId: text("seller_id").notNull().references(() => users.id),
  priceCredits: integer("price_credits").notNull(),
  earningTenthsJpy: integer("earning_tenths_jpy").notNull(), // priceCredits * 56 (7 JPY * 0.8, exact)
  platformTenthsJpy: integer("platform_tenths_jpy").notNull(), // priceCredits * 14
  idempotencyKey: text("idempotency_key").notNull().unique(), // wf:<buyerId>:<workflowId>
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("studio_purchases_workflow_idx").on(t.workflowId), index("studio_purchases_buyer_idx").on(t.buyerId)]);

// Creator cash ledger (real JPY, separate from credits per PRD 6.5). Append-only. Tenths of yen.
export const studioCreatorEarningsLedger = pgTable("studio_creator_earnings_ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  creatorId: text("creator_id").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  entryType: text("entry_type").notNull(), // sale | payout | adjustment
  amountTenthsJpy: integer("amount_tenths_jpy").notNull(), // signed
  purchaseId: uuid("purchase_id"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("studio_creator_earnings_creator_idx").on(t.creatorId)]);

export const studioCreatorBalances = pgTable("studio_creator_balances", {
  creatorId: text("creator_id").primaryKey().references(() => users.id),
  balanceTenthsJpy: integer("balance_tenths_jpy").notNull().default(0),
  stripeConnectAccountId: text("stripe_connect_account_id"),
  connectDetailsSubmitted: boolean("connect_details_submitted").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
