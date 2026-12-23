// Credit usage history (CRH). READ-ONLY view over the append-only studio_billing_ledger.
// Lists CONFIRMED credit movements only: settled generation charges (actual usage),
// refunds, grants, purchases and adjustments. Pre-run quotes/estimates and unsettled
// tickets never appear here, and this module never writes to the ledger or balances.
import { and, desc, eq, inArray, lt, ne, or } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { db } from "../db/index.js";
import { studioBillingLedger, studioBillingQuotes, studioBillingTickets } from "../db/node-billing-schema.js";
import { studioNodeRuns } from "../db/node-studio-schema.js";
import { studioModel } from "../node-studio/catalog.js";
import { auth } from "../auth.js";

// One user action can fan out into one ledger row per lot (e.g. a generation drawing
// plan + pack under "<base>:<lot>"). Group those rows back into a single history event
// keyed by the shared idempotency base.
const LOT_SUFFIX = /:(signup_bonus|pack|plan)$/;

export const RAW_PAGE = 150; // raw ledger rows per page; a group never exceeds one row per lot

export type RawRow = {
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
  model?: string; // generation events only: catalog label of the model that ran (raw id if since removed)
};

export const groupKey = (row: RawRow): string => row.idempotencyKey.replace(LOT_SUFFIX, "");

// Generation events name the model that actually ran. A generation group key is
// "gen:<providerRunId>" (refunds: "refund:gen:<providerRunId>"), where providerRunId
// is the Kie task id on provider-task paths or the studio_node_runs id on chat/local
// paths. Resolve through the run row first (the actual executed model); runs cascade
// away with a deleted workflow, so fall back to the ticket -> quote chain. Never
// inferred from amounts, never fabricated when unresolvable.
export const GEN_GROUP_KEY = /^(?:refund:)?gen:(.+)$/;
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveGenerationModels(userId: string, groupKeys: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(groupKeys.map((k) => GEN_GROUP_KEY.exec(k)?.[1]).filter((x): x is string => Boolean(x)))];
  const byRunRef = new Map<string, string>();
  if (!ids.length) return byRunRef;
  const uuidIds = ids.filter((x) => UUIDISH.test(x));
  const runRows = await db
    .select({
      id: studioNodeRuns.id,
      kieTaskId: studioNodeRuns.kieTaskId,
      modelId: studioNodeRuns.modelId,
    })
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.userId, userId),
        or(inArray(studioNodeRuns.kieTaskId, ids), uuidIds.length ? inArray(studioNodeRuns.id, uuidIds) : undefined),
      ),
    );
  for (const r of runRows) {
    if (!r.modelId) continue;
    if (r.kieTaskId) byRunRef.set(r.kieTaskId, r.modelId);
    byRunRef.set(r.id, r.modelId);
  }

  const missing = ids.filter((x) => !byRunRef.has(x));
  if (missing.length) {
    const missingUuid = missing.filter((x) => UUIDISH.test(x));
    const tickets = await db
      .select({
        id: studioBillingTickets.id,
        providerRunId: studioBillingTickets.providerRunId,
        quoteId: studioBillingTickets.quoteId,
      })
      .from(studioBillingTickets)
      .where(
        and(
          eq(studioBillingTickets.userId, userId),
          or(
            inArray(studioBillingTickets.providerRunId, missing),
            missingUuid.length ? inArray(studioBillingTickets.id, missingUuid) : undefined,
          ),
        ),
      );
    const quoteIds = [...new Set(tickets.map((t) => t.quoteId))];
    const quotes = quoteIds.length
      ? await db
          .select({ id: studioBillingQuotes.id, modelId: studioBillingQuotes.modelId })
          .from(studioBillingQuotes)
          .where(and(eq(studioBillingQuotes.userId, userId), inArray(studioBillingQuotes.id, quoteIds)))
      : [];
    const quoteModel = new Map(quotes.map((q) => [q.id, q.modelId] as const));
    for (const t of tickets) {
      const m = quoteModel.get(t.quoteId);
      if (!m) continue;
      if (t.providerRunId) byRunRef.set(t.providerRunId, m);
      byRunRef.set(t.id, m);
    }
  }

  return byRunRef;
}

async function requireUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }

  return session.user as { id: string };
}

export function encodeCursor(row: RawRow): string {
  return Buffer.from(JSON.stringify({ t: row.createdAt.toISOString(), id: row.id }), "utf8").toString("base64url");
}

export function decodeCursor(raw: unknown): { t: Date; id: string } | null {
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
    const user = await requireUser(req, reply);
    if (!user) return;
    const rawCursor = req.query?.cursor;
    const cursor = decodeCursor(rawCursor);
    if (rawCursor && !cursor) {
      return reply.code(400).send({ error: { code: "invalid_cursor", message: "ページ位置が不正です。" } });
    }

    const rows = (await db
      .select({
        id: studioBillingLedger.id,
        idempotencyKey: studioBillingLedger.idempotencyKey,
        entryType: studioBillingLedger.entryType,
        amount: studioBillingLedger.amount,
        lot: studioBillingLedger.lot,
        createdAt: studioBillingLedger.createdAt,
      })
      .from(studioBillingLedger)
      .where(
        and(
          eq(studioBillingLedger.userId, user.id),
          // Internal conversion exactly-once markers are not credit events; never shown.
          ne(studioBillingLedger.entryType, "conversion_reported"),
          cursor
            ? or(
                lt(studioBillingLedger.createdAt, cursor.t),
                and(eq(studioBillingLedger.createdAt, cursor.t), lt(studioBillingLedger.id, cursor.id)),
              )
            : undefined,
        ),
      )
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
    // Attach the model label to generation events (debits and refunds) when the
    // underlying run is resolvable; other entry types never carry one.
    const genModels = await resolveGenerationModels(
      user.id,
      events.map((e) => e.id),
    );
    for (const e of events) {
      const genId = GEN_GROUP_KEY.exec(e.id)?.[1];
      const modelId = genId ? genModels.get(genId) : undefined;
      if (modelId) e.model = studioModel(modelId)?.label ?? modelId;
    }

    return { events, nextCursor: hasMore && lastRow ? encodeCursor(lastRow) : null };
  });
}
