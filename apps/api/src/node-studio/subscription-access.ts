import { PLAN_VALUES } from "../node-billing/plan-value-policy.js";
import type { BillingService, StudioPlanState } from "./billing-service.js";
import { StudioError } from "./types.js";

// Credit balance, saved card and per-workflow purchases are not app access.
// Subscription access lasts through the paid period, including cancellation
// scheduled for its end. This helper never settles, purchases or changes data.
export function subscriptionAllowsAppUse(plan: StudioPlanState | null | undefined, now: Date = new Date()): boolean {
  if (!plan?.planKey || !Object.hasOwn(PLAN_VALUES, plan.planKey) || !plan.activeUntil) return false;
  const until = plan.activeUntil instanceof Date ? plan.activeUntil.getTime() : Date.parse(plan.activeUntil);
  return Number.isFinite(now.getTime()) && Number.isFinite(until) && until > now.getTime();
}

export async function hasAppSubscription(
  billing: Pick<BillingService, "getPlanState">,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  return subscriptionAllowsAppUse(await billing.getPlanState(userId), now);
}

export async function requireAppSubscription(
  billing: Pick<BillingService, "getPlanState">,
  userId: string,
): Promise<void> {
  if (!(await hasAppSubscription(billing, userId)))
    throw new StudioError(402, "subscription_required", "この機能を利用するには月額プランへの登録が必要です。");
}

// Only metadata, account/payment recovery and dedicated moderation are exempt.
// Match the normalized URL pathname, not a broad shared-prefix allowance.
export function subscriptionGateExempt(method: string, path: string): boolean {
  if (!path.startsWith("/api/studio/")) return true;
  if (
    ["/api/studio/onboarding/survey", "/api/studio/onboarding/timezone"].includes(path) &&
    ["GET", "POST"].includes(method)
  )
    return true;
  if (path.startsWith("/api/studio/billing/")) return true;
  if (path.startsWith("/api/studio/admin/")) return true; // each route requires admin
  if (method === "GET" && path === "/api/studio/analytics-config") return true; // TRK #58: public by design - the SPA fetches it signed-out at boot to decide which tags load; it exposes only browser-public IDs
  if (method === "GET" && ["/api/studio/catalog", "/api/studio/marketplace"].includes(path)) return true;
  if (method === "GET" && /^\/api\/studio\/shared\/[^/]+$/.test(path)) return true;
  if (method === "POST" && /^\/api\/studio\/shared\/[^/]+\/report$/.test(path)) return true;
  if (method === "GET" && ["/api/studio/dev/mcp-inflight", "/api/studio/dev/mock-capture"].includes(path)) return true; // v5-candidate (sandbox validation): exact method+path pairs only, never a /dev/ prefix
  if (method === "POST" && path === "/api/studio/dev/mock-control") return true; // routes keep their OWN hard gates: STUDIO_MCP_CLONE + raw loopback peer + exact token, 404 otherwise
  if (method === "GET" && /^\/api\/studio\/dev\/open-workflow\/[^/]+$/.test(path)) return true; // loopback-only session bootstrap
  return false;
}
