// Credit usage history (CRH). READ-ONLY view over the append-only studio_billing_ledger.
// Lists CONFIRMED credit movements only: settled generation charges (actual usage),
// refunds, grants, purchases and adjustments. Pre-run quotes/estimates and unsettled
// tickets never appear here, and this module never writes to the ledger or balances.
import { and, desc, eq, lt, or } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { db } from "../db/index.js";
import { studioBillingLedger } from "../db/node-billing-schema.js";
import { auth } from "../auth.js";

// One user action can fan out into one ledger row per lot (e.g. a generation drawing
// plan + pack under "<base>:<lot>"). Group those rows back into a single history event
// keyed by the shared idempotency base.
const LOT_SUFFIX = /:(signup_bonus|pack|plan)$/;

const RAW_PAGE = 150; // raw ledger rows per page; a group never exceeds one row per lot

type RawRow = {
  id: string;
  idempotencyKey: string;
  entryType: string;
  amount: number;
  lot: string;
  createdAt: Date;
};

export type CreditHistoryEvent = {
  id: string; // idempotency base shared by the grouped rows
  occurredAt: string;
  type: string; // ledger entry_type (debit_generation, refund_generation, grants, ...)
  credits: number; // signed total (negative = spent)
  lots: Record<string, number>; // signed per-lot split, nonzero entries only
};

const groupKey = (row: RawRow): string => row.idempotencyKey.replace(LOT_SUFFIX, "");

async function requireUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }
  return session.user as { id: string };
}

function encodeCursor(row: RawRow): string {
  return Buffer.from(JSON.stringify({ t: row.createdAt.toISOString(), id: row.id }), "utf8").toString("base64url");
}

function decodeCursor(raw: unknown): { t: Date; id: string } | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const t = new Date(v.t);
    if (typeof v.id !== "string" || !v.id || !Number.isFinite(t.getTime())) return null;
    return { t, id: v.id };
  } catch {
    return null;
  }
}

export function registerBillingHistoryRoutes(app: FastifyInstance) {
  app.get("/api/studio/billing/history", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    const rawCursor = req.query?.cursor;
    const cursor = decodeCursor(rawCursor);
    if (rawCursor && !cursor) {
      return reply.code(400).send({ error: { code: "invalid_cursor", message: "ページ位置が不正です。" } });
    }
    const rows = (await db.select({
      id: studioBillingLedger.id,
      idempotencyKey: studioBillingLedger.idempotencyKey,
      entryType: studioBillingLedger.entryType,
      amount: studioBillingLedger.amount,
      lot: studioBillingLedger.lot,
      createdAt: studioBillingLedger.createdAt,
    }).from(studioBillingLedger)
      .where(and(
        eq(studioBillingLedger.userId, user.id),
        cursor ? or(
          lt(studioBillingLedger.createdAt, cursor.t),
          and(eq(studioBillingLedger.createdAt, cursor.t), lt(studioBillingLedger.id, cursor.id)),
        ) : undefined,
      ))
      .orderBy(desc(studioBillingLedger.createdAt), desc(studioBillingLedger.id))
      .limit(RAW_PAGE)) as RawRow[];

    // Group adjacent rows sharing one idempotency base, newest first.
    const groups: { key: string; rows: RawRow[] }[] = [];
    for (const row of rows) {
      const key = groupKey(row);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.rows.push(row);
      else groups.push({ key, rows: [row] });
    }
    // A full page means more rows may follow, and the last group's remaining lot rows
    // could fall beyond the window; drop it so it arrives whole on the next page.
    let hasMore = rows.length === RAW_PAGE;
    if (hasMore && groups.length > 1) groups.pop();
    else if (hasMore) hasMore = false;
    const tailRows = groups.length ? groups[groups.length - 1].rows : [];
    const lastRow = tailRows[tailRows.length - 1];

    const events: CreditHistoryEvent[] = groups.map((g) => {
      const lots: Record<string, number> = {};
      let credits = 0;
      for (const r of g.rows) {
        credits += Number(r.amount);
        if (Number(r.amount) !== 0) lots[r.lot] = (lots[r.lot] ?? 0) + Number(r.amount);
      }
      return { id: g.key, occurredAt: g.rows[0].createdAt.toISOString(), type: g.rows[0].entryType, credits, lots };
    });
    return { events, nextCursor: hasMore && lastRow ? encodeCursor(lastRow) : null };
  });
}
