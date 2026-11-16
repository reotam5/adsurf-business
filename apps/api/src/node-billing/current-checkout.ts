import {db} from "../db/index.js";
import {sql} from "drizzle-orm";
import {planChangeSchemaReady,currentBinding} from "./plan-current-binding.js";
import {approvedPackDisplay} from "./approved-pack-display.js";
import type {NodeBillingDeps} from "./routes.js";
import {USD_PACKS,KIE_CREDITS_PER_APP_CREDIT,SIGNUP_BONUS_CREDITS} from "./catalog.js";
import {subscriptionAllowsAppUse} from "../node-studio/subscription-access.js";
import {getPlanState} from "./helpers.js";
import {BillingError} from "./errors.js";
import {getStripe,getPublishableKey,resolvePackPriceId} from "./stripe.js";
import {resolveCheckoutSession} from "./webhook.js";
import {planSalesEnabled,planSaleCatalog} from "./plan-sale-catalog.js";
import {planValueEnabled} from "./plan-value.js";
import {PLAN_VALUES,type ValuePlanKey} from "./plan-value-policy.js";
import {marketplacePurchaseCapability} from "./marketplace-gate.js";
import {workflowCheckoutCapability} from "./money-stripe.js";
export type CheckoutUser={id:string,email?:string|null};
const effectsEnabled=()=>process.env.STUDIO_BILLING_EFFECTS_ENABLED==="true";
export const packSalesEnabled=()=>process.env.STUDIO_USD_PACK_SALES_ENABLED==="1";
function requireEffectsEnabled(){if(!effectsEnabled())throw new BillingError("stripe_effects_not_enabled","決済機能はまだ有効化されていません。",503)}
async function rejectSuspended(deps:NodeBillingDeps,id:string){if(await deps.isUserSuspended(id))throw new BillingError("user_suspended","このアカウントは停止されています。",403)}

export async function getCurrentBillingCatalog(user:CheckoutUser){
    // Capability DTO (UI v10 contract): purchasesEnabled is the SERVER truth - it is exactly
    // the flag gating the checkout effect route, never a client-invented or "later" value.
    // Per-item available/purchaseNote reflect the actual policy gates; absent flag on the
    // client renders unavailable (fail-closed for money).
    const effects=effectsEnabled();
    const changes=effects&&process.env.STUDIO_PLAN_CHANGES_ENABLED==='1'&&process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED==='1'&&await planChangeSchemaReady(db);
    const owner=changes?(await db.execute(sql`SELECT stripe_subscription_id FROM studio_billing_customers WHERE user_id=${user.id}`))[0]:null;
    const binding=owner?.stripe_subscription_id?await currentBinding(db,String(owner.stripe_subscription_id),user.id):null;
    const effectsNote="決済機能はまだ有効化されていません。";
    return {
      kieCreditsPerAppCredit: KIE_CREDITS_PER_APP_CREDIT,
      signupBonusCredits: SIGNUP_BONUS_CREDITS,
      purchasesEnabled: effects,
      planChangesEnabled: !!(changes&&binding),
      planChangeInterval: binding?.interval??null,
      ...marketplacePurchaseCapability(),
      ...workflowCheckoutCapability(),
      ...(effects ? {} : { purchaseNote: effectsNote }),
      packs: await approvedPackDisplay(user),
      plans: await planSaleCatalog(effects && planSalesEnabled(user.id)),
      effectsEnabled: effects,
    };
}
export async function createCurrentCheckout(user:CheckoutUser,deps:NodeBillingDeps,body:any){
      requireEffectsEnabled();
      await rejectSuspended(deps, user.id);
      const itemKey = String(body?.item ?? "");
      const pack = (USD_PACKS as Record<string, any>)[itemKey];
      const plan = (PLAN_VALUES as Record<string, any>)[itemKey];
      if (!pack && !plan) throw new BillingError("invalid_item", "購入項目が不正です。");
      if(pack&&!packSalesEnabled())throw new BillingError("pack_sales_unavailable","追加クレジットの購入は準備中です。",503);
      if(pack&&!subscriptionAllowsAppUse(await getPlanState(user.id)))throw new BillingError("subscription_required","追加クレジットの購入には月額プランへの登録が必要です。",402);
      // Plan terms are validated by the published sale row itself (plan-sales.ts); the
      // legacy JPY policy gate is gone with the JPY lane.
      const client = await (deps.getStripeClient ?? getStripe)();
      let priceId:string;
      if(plan){if(!planSalesEnabled(user.id))throw new BillingError("sale_unavailable","プラン購入は準備中です。",503);const interval=body?.interval;if(interval!=='month'&&interval!=='year')throw new BillingError('invalid_interval','請求間隔を選択してください。',400);const{readPlanSale}=await import('./plan-sales.js');const sale=(await readPlanSale(itemKey)).published;const id=interval==='year'?sale?.annual_stripe_price_id:sale?.monthly_stripe_price_id;if(!id)throw new BillingError('sale_unavailable','プラン価格を準備中です。',503);priceId=String(id)}else priceId=await resolvePackPriceId(client,pack);
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      // BUY: the canvas purchase modal sends returnTo so the buyer lands back on the editor.
      // Whitelist in-app paths only - never an arbitrary redirect target.
      const returnTo = typeof body?.returnTo === "string" ? body.returnTo : null;
      if (returnTo !== null && !/^(?:\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?|\/w\/[A-Za-z0-9_-]+)$/.test(returnTo)) throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
      // Durable intent first, external-session verification before any fresh session, same-key
      // retry after timeouts - see resolveCheckoutSession in ./webhook.ts (security 2026-11-04).
      const session = await resolveCheckoutSession(client, {
        userId: user.id, userEmail: (user as { email?: string }).email ?? null, itemKey, kind: pack ? "pack" : "plan", stripePriceId: priceId, webUrl, returnTo,
      });
      return { checkout: { id: session.sessionId, url: session.url, clientSecret: session.clientSecret, publishableKey: await getPublishableKey() } };
}
