/**
 * Authenticated admin fee-readiness read endpoint (BIL #12 v2; READ-ONLY).
 * Exposes getPayoutFeeReadiness (stored payout row + stored route snapshot
 * evidence; shared registry validators/classifier) for the admin/account
 * HELD-state itemization surface. No effects gate: this route performs no
 * provider call, no mutation and no money effect, so it does not wait on
 * STUDIO_BILLING_EFFECTS_ENABLED. Auth mirrors routes.ts exactly
 * (session + currentAdmin). The execution capability is injected by the
 * owning wiring from the ACTUAL deps composition, never assumed here.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { auth } from "../auth.js";
import { currentAdmin, refreshAdminState } from "../node-studio/admin-state.js";
import { BillingError, billingErrorBody } from "./errors.js";
import { getPayoutFeeReadiness } from "./creator-payout-fee-diagnostics.js";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type PayoutFeeReadinessRouteDeps = {
  /** Actual composition state from the owning deps assembly (safe OFF). */
  feeExecutionCapability: () => { sendingFeeGate: "wired" | "not_wired" };
};

// Same shape as requireAdminUser in routes.ts.
async function requireAdminUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  const u = session?.user as { id: string; email?: string } | undefined;
  if (!u?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }

  await refreshAdminState();
  if (!currentAdmin(u)) {
    reply.code(403).send({ error: { code: "forbidden", message: "管理者権限がありません。" } });
    return null;
  }

  return { id: u.id };
}

function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof BillingError) return reply.code(error.statusCode).send(billingErrorBody(error));
  throw error;
}

export function registerPayoutFeeReadinessRoutes(app: FastifyInstance, deps: PayoutFeeReadinessRouteDeps) {
  app.post("/api/studio/billing/admin/payouts/fee-readiness", async (req: any, reply: FastifyReply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      const payoutId = String(req.body?.payoutId ?? "");
      if (!UUID_RE.test(payoutId)) throw new BillingError("invalid_request", "payoutId が必要です。", 400);
      return await getPayoutFeeReadiness(payoutId, { execution: deps.feeExecutionCapability() });
    } catch (e) {
      return handleError(reply, e);
    }
  });
}
