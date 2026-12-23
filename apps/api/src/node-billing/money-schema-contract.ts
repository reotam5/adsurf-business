// The studio_money_* schema contract, in ONE place. The runtime probe (money-stripe.ts)
// and the migration guard (money-migration.sql DO block) MUST both implement exactly this
// contract - update them together. Exactness is the point: a partial or legacy shape must
// fail closed ("incompatible"), never silently lack a column, type, or constraint the code
// relies on.
export const MONEY_TABLES = [
  "studio_money_orders",
  "studio_money_payment_events",
  "studio_money_entitlements",
] as const;

// information_schema data_type spellings.
export const REQUIRED_COLUMNS: Record<string, Record<string, string>> = {
  studio_money_orders: {
    id: "uuid",
    buyer_id: "text",
    workflow_id: "uuid",
    seller_id: "text",
    workflow_version: "integer",
    workflow_title_snapshot: "text",
    seller_reference_snapshot: "text",
    price_basis_version: "text",
    price_minor: "integer",
    currency: "text",
    currency_exponent: "integer",
    idempotency_key: "text",
    status: "text",
    provider_payment_id: "text",
    provider_checkout_session_id: "text",
    expires_at: "timestamp with time zone",
    created_at: "timestamp with time zone",
    updated_at: "timestamp with time zone",
  },
  studio_money_payment_events: {
    provider_event_id: "text",
    order_id: "uuid",
    event_type: "text",
    signature_verified: "boolean",
    payload_sha256: "text",
    amount_minor: "integer",
    currency: "text",
    currency_exponent: "integer",
    provider_payment_id: "text",
    reconciliation_reason: "text",
    processed_at: "timestamp with time zone",
    created_at: "timestamp with time zone",
  },
  studio_money_entitlements: {
    id: "uuid",
    buyer_id: "text",
    workflow_id: "uuid",
    order_id: "uuid",
    workflow_version: "integer",
    created_at: "timestamp with time zone",
  },
};

// Uniqueness/primary-key invariants the code depends on (sorted column lists):
// - orders PK(id); idempotent replay UNIQUE(buyer_id, idempotency_key); one session per
//   binding UNIQUE(provider_checkout_session_id)
// - events PK(provider_event_id): exactly-once event processing
// - entitlements PK(id); never-double-grant UNIQUE(buyer_id, workflow_id)
export const REQUIRED_UNIQUENESS: Record<string, string[][]> = {
  studio_money_orders: [["id"], ["buyer_id", "idempotency_key"], ["provider_checkout_session_id"]],
  studio_money_payment_events: [["provider_event_id"]],
  studio_money_entitlements: [["id"], ["buyer_id", "workflow_id"]],
};

export type MoneySchemaStatus = "ready" | "absent" | "incompatible";

export function evaluateMoneySchema(
  columns: Array<{ table_name: string; column_name: string; data_type: string }>,
  constraints: Array<{ table_name: string; cols: string[] }>,
): MoneySchemaStatus {
  const presentTables = new Set(columns.map((c) => c.table_name));
  if (!MONEY_TABLES.some((t) => presentTables.has(t))) return "absent";
  for (const t of MONEY_TABLES) {
    const got = new Map(columns.filter((c) => c.table_name === t).map((c) => [c.column_name, c.data_type]));
    for (const [col, ty] of Object.entries(REQUIRED_COLUMNS[t])) {
      if (got.get(col) !== ty) return "incompatible";
    }

    const cons = constraints.filter((c) => c.table_name === t).map((c) => [...c.cols].sort().join(","));
    for (const req of REQUIRED_UNIQUENESS[t]) {
      if (!cons.includes([...req].sort().join(","))) return "incompatible";
    }
  }

  return "ready";
}
