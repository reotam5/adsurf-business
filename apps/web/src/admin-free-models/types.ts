/** The plan tiers the free-image-model matrix covers, in tier order. */
export const FREE_MODEL_TIERS = ["plan_intro", "plan_mid", "plan_pro"] as const;

export type FreeModelTier = (typeof FREE_MODEL_TIERS)[number];

/** Tier names as the matrix header shows them. */
export const FREE_MODEL_TIER_LABELS: Record<FreeModelTier, string> = {
  plan_intro: "STARTER",
  plan_mid: "PRO",
  plan_pro: "MAX",
};

/** The free-image-model endpoint's payload: which models each plan includes. */
export type FreeModelsConfig = {
  plans: { planKey: string; modelIds: string[] }[];
};

export type ModelIdsByPlan = Record<string, string[]>;

export type SaveStatusByPlan = Record<string, string>;
