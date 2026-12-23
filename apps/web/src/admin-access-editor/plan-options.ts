/** Tier names shown in the admin access editor. */
export const ACCESS_PLAN_LABELS: Record<string, string> = {
  plan_intro: "Starter",
  plan_mid: "Pro",
  plan_pro: "Max",
};

/** The tiers the editor can grant, in tier order. "none" is offered separately. */
export const ACCESS_PLAN_KEYS = ["plan_intro", "plan_mid", "plan_pro"] as const;

/** The tier the account is on now; unknown keys read as no plan. */
export const currentPlanLabel = (planKey: string, noneLabel: string) => ACCESS_PLAN_LABELS[planKey] ?? noneLabel;

/** The tier being granted; the select only offers known keys, anything else reads as Starter. */
export const targetPlanLabel = (planKey: string, noneLabel: string) =>
  planKey === "none" ? noneLabel : (ACCESS_PLAN_LABELS[planKey] ?? "Starter");
