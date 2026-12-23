import type { FastifyInstance } from "fastify";
import { BillingError } from "./errors.js";
import { appPlanChangeDeps } from "./plan-change-app.js";
import { prepareUpgradeQuote, confirmUpgrade, reconcileUpgrade, type PlanChangeDeps } from "./plan-change-service.js";
import { prepareDowngrade, confirmDowngrade, reconcileDowngrade } from "./plan-change-downgrade.js";
import { getOwnedPlanChange, abandonPreparedPlanChange } from "./plan-change-requests.js";
import { planChangeLane, type ChangePlan } from "./plan-change-policy.js";
export type ChangeRouteDeps = {
  requireUser: (req: any, reply: any) => Promise<{ id: string } | null>;
  rejectSuspended: (userId: string) => Promise<void>;
  client: () => Promise<any>;
  expectedLivemode: () => Promise<boolean>;
  requireEffects: () => void;
  handleError: (reply: any, error: unknown) => any;
  planDeps?: (client: any) => PlanChangeDeps;
};

function gate() {
  if (process.env.STUDIO_PLAN_CHANGES_ENABLED !== "1")
    throw new BillingError("plan_changes_disabled", "Plan changes are not enabled yet.", 503);
}

const ranks: Record<string, number> = { plan_intro: 0, plan_mid: 1, plan_pro: 2 };

export function planChangeDTO(r: any) {
  const c = r.change_snapshot as ChangePlan;
  return {
    requestId: String(r.id),
    kind: c.kind,
    status: String(r.status),
    currentPlan: c.current.planKey,
    targetPlan: c.target.planKey,
    interval: c.target.interval,
    effectiveAt: c.effectiveAt,
    amountDueMinor: r.provider_quote?.amountDueMinor ?? 0,
    currency: "usd" as const,
  };
}

export function registerPlanChangeRoutes(app: FastifyInstance, deps: ChangeRouteDeps) {
  const run =
    (fn: (u: { id: string }, req: any, p: PlanChangeDeps) => Promise<any>) => async (req: any, reply: any) => {
      const user = await deps.requireUser(req, reply);
      if (!user) return;
      try {
        gate();
        deps.requireEffects();
        await deps.rejectSuspended(user.id);
        const client = await deps.client();
        return await fn(
          user,
          req,
          deps.planDeps
            ? deps.planDeps(client)
            : appPlanChangeDeps(client, { expectedLivemode: deps.expectedLivemode }),
        );
      } catch (e) {
        return deps.handleError(reply, e);
      }
    };
  app.post(
    "/api/studio/billing/plan-change/quote",
    run(async (user, req, p) => {
      const body = req.body ?? {},
        key = String(body.requestKey ?? ""),
        target = String(body.planKey ?? ""),
        interval = body.interval;
      if (!Object.hasOwn(ranks, target) || (interval !== "month" && interval !== "year"))
        throw new BillingError("invalid_plan_change", "Choose a plan and billing interval.", 400);
      const current = await p.current(user.id);
      const row =
        planChangeLane(current.planKey, current.interval, target as ChangePlan["target"]["planKey"], interval) ===
        "upgrade"
          ? await prepareUpgradeQuote(p, user.id, key, target, interval)
          : await prepareDowngrade(p, user.id, key, target, interval);
      return { change: planChangeDTO(row) };
    }),
  );
  app.post(
    "/api/studio/billing/plan-change/confirm",
    run(async (user, req, p) => {
      const requestId = String(req.body?.requestId ?? "");
      const row = await getOwnedPlanChange(user.id, requestId);
      if (!row) throw new BillingError("plan_change_not_found", "Plan change not found.", 404);
      const result =
        row.kind === "upgrade"
          ? await confirmUpgrade(p, user.id, requestId, req.body?.amountDueMinor)
          : await confirmDowngrade(p, user.id, requestId);
      return { change: planChangeDTO(await getOwnedPlanChange(user.id, requestId)), result };
    }),
  );
  app.post(
    "/api/studio/billing/plan-change/reconcile",
    run(async (user, req, p) => {
      const requestId = String(req.body?.requestId ?? ""),
        row = await getOwnedPlanChange(user.id, requestId);
      if (!row) throw new BillingError("plan_change_not_found", "Plan change not found.", 404);
      const result =
        row.status === "prepared"
          ? { status: "prepared" }
          : row.kind === "upgrade"
            ? await reconcileUpgrade(p, user.id, requestId)
            : await reconcileDowngrade(p, user.id, requestId);
      return { change: planChangeDTO(await getOwnedPlanChange(user.id, requestId)), result };
    }),
  );
  app.post(
    "/api/studio/billing/plan-change/abandon",
    run(async (user, req) => ({
      change: planChangeDTO(await abandonPreparedPlanChange(user.id, String(req.body?.requestId ?? ""))),
    })),
  );
}
