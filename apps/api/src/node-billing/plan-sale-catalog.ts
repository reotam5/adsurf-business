import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { STUDIO_MODELS } from "../node-studio/catalog.js";
import { listPlanSales } from "./plan-sales.js";
import { validatePlanSaleTerms, intervalSaleTerms } from "./plan-sale-terms.js";
import { PLAN_VALUES, type ValuePlanKey } from "./plan-value-policy.js";
import { imageModelDef, priceImage } from "../image-models.js";
import { videoModelDef, priceVideo } from "../video-models.js";
import { kieToAppCredits } from "./catalog.js";
export const planSalesEnabled = (userId: string) =>
  process.env.STUDIO_PLAN_SALES_ENABLED === "1" &&
  (!process.env.STUDIO_PLAN_SALES_QA_USER_ID || process.env.STUDIO_PLAN_SALES_QA_USER_ID === userId);

export async function planSaleCatalog(effects: boolean) {
  const eligibility = await db.execute(
    sql`SELECT p.plan_key,p.model_id,m.enabled,m.max_preview FROM studio_plan_free_image_models p LEFT JOIN studio_admin_model_overrides m ON m.model_id=p.model_id`,
  );
  const image = priceImage(imageModelDef("seedream-4")!, { resolution: "1K", referenceCount: 0 }),
    video = priceVideo(videoModelDef("runway")!, { resolution: "720p", duration: 5 });
  if (!image || !video || !image.exact || !video.exact) throw new Error("plan_example_price_unavailable");
  const imageCredit = kieToAppCredits(Math.ceil(image.providerCredits)),
    videoCredit = kieToAppCredits(Math.ceil(video.providerCredits));
  return (await listPlanSales()).plans.map((row) => {
    const k = row.planKey as ValuePlanKey,
      v = PLAN_VALUES[k],
      published = row.published,
      terms = published ? validatePlanSaleTerms(published.terms, true) : null;
    const intervals = terms
      ? Object.fromEntries(
          (["month", "year"] as const).map((interval) => {
            const t = intervalSaleTerms(terms, interval);
            return [
              interval,
              {
                saleId: published!.id,
                ...t,
                available:
                  effects &&
                  !!(interval === "year" ? published!.annual_stripe_price_id : published!.monthly_stripe_price_id),
                imageExample: {
                  model: "Seedream 4",
                  settings: "1K",
                  count: Math.floor(t.monthlyCredits! / imageCredit),
                },
                videoExample: {
                  model: "Runway Gen4",
                  settings: "720p · 5s",
                  count: Math.floor(t.monthlyCredits! / videoCredit),
                },
              },
            ];
          }),
        )
      : {};
    return {
      key: k,
      nameJa: v.label,
      creditsPerMonth: terms?.monthlyCredits ?? 0,
      storageQuotaBytes: v.storageBytes,
      trialUnlimited: true,
      freeImageModels: STUDIO_MODELS.filter(
        (m) =>
          m.kind === "image" &&
          m.executable &&
          m.execution !== "none" &&
          m.selectable !== false &&
          eligibility.some(
            (e: any) =>
              e.plan_key === k && e.model_id === m.id && e.enabled !== false && (!e.max_preview || k === "plan_pro"),
          ),
      ).map((m) => ({ id: m.id, label: m.label })),
      mcpAccess: v.mcp,
      maxPreview: k === "plan_pro",
      valuePolicy: true,
      currency: "usd",
      intervals,
      available: effects && !!published,
    };
  });
}
