import {USD_PACKS} from './catalog.js';
import {BillingError} from './errors.js';
import {subscriptionAllowsAppUse} from '../node-studio/subscription-access.js';
import {getPlanState} from './helpers.js';
import {getStripe,getPublishableKey,resolvePackPriceId,expectedStripeLivemode} from './stripe.js';
import {resolveCheckoutSession} from './webhook.js';
export async function createApprovedPackCheckout(user:any,deps:any,body:any){
 if(process.env.STUDIO_BILLING_EFFECTS_ENABLED!=='true'||process.env.STUDIO_USD_PACK_SALES_ENABLED!=='1')throw new BillingError('pack_sales_unavailable','追加クレジットの購入は準備中です。',503);
 if(await deps.isUserSuspended(user.id))throw new BillingError('user_suspended','このアカウントは停止されています。',403);
 if(!subscriptionAllowsAppUse(await getPlanState(user.id)))throw new BillingError('subscription_required','追加クレジットの購入には月額プランへの登録が必要です。',402);
 const pack=(USD_PACKS as Record<string,any>)[String(body?.item??'')];if(!pack)throw new BillingError('invalid_item','購入項目が不正です。');
 const client=await(deps.getStripeClient??getStripe)();const stripePriceId=await resolvePackPriceId(client,pack,await(deps.getExpectedLivemode??expectedStripeLivemode)());
 const returnTo=typeof body?.returnTo==='string'?body.returnTo:null;
 if(returnTo!==null&&!/^(?:\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?|\/w\/[A-Za-z0-9_-]+)$/.test(returnTo))throw new BillingError('invalid_return_to','戻り先が不正です。',400);
 const s=await resolveCheckoutSession(client,{userId:user.id,userEmail:user.email??null,itemKey:pack.key,kind:'pack',stripePriceId,webUrl:process.env.WEB_URL??'http://localhost:5173',returnTo});
 return{checkout:{id:s.sessionId,url:s.url,clientSecret:s.clientSecret,publishableKey:await getPublishableKey()}};
}
