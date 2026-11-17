import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
const root='/home/sandbox/del-legacy-closure/del-legacy-code-closure';
const {sql:pg}=await import(root+'/api/dist/db/index.js');const {fulfillSaleInvoice}=await import(root+'/api/dist/node-billing/plan-sale-webhook.js');const {replayPendingInvoicePaid}=await import(root+'/api/dist/node-billing/webhook-test-export.js');
const results=[];const uid='legacy_invoice_'+randomUUID().slice(0,8),subId='sub_'+uid,customer='cus_'+uid,priceId='price_'+uid,eventId='evt_'+uid;const saleId=randomUUID(),intentId=randomUUID();
const terms={currency:'usd',monthlyPriceCents:1000,annualMonthlyPriceCents:900,monthlyCompareCents:null,annualMonthlyCompareCents:null,monthlyCredits:100,annualMonthlyCredits:100};const start=Math.floor(Date.now()/1000)-3600;const d=new Date(start*1000);d.setUTCMonth(d.getUTCMonth()+1);const end=Math.floor(d.getTime()/1000);
const invoice={id:'in_'+uid,subscription:subId,customer,livemode:false,status:'paid',currency:'usd',amount_paid:1000,billing_reason:'subscription_create',lines:{has_more:false,data:[{price:{id:priceId},quantity:1,amount:1000,currency:'usd',period:{start,end}}]}};
const sub={id:subId,customer,livemode:false,status:'active',metadata:{userId:uid,itemKey:'plan_mid'},billing_cycle_anchor:start,items:{data:[{price:{id:priceId},quantity:1}]}};let reads=0;const client={subscriptions:{retrieve:async(id)=>{assert.equal(id,subId);reads++;return sub}}};
try{
 await pg`INSERT INTO "user"(id,name,email) VALUES(${uid},'Synthetic',${uid+'@invalid.test'})`;await pg`INSERT INTO studio_plan_sales(id,plan_key,version,status,terms,monthly_stripe_price_id) VALUES(${saleId},'plan_mid',${Number.parseInt(randomUUID().slice(0,7),16)},'archived',${JSON.stringify(terms)}::jsonb,${priceId})`;
 await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,stripe_subscription_id,plan_key) VALUES(${uid},${customer},${subId},'plan_mid')`;
 await pg`INSERT INTO studio_billing_checkout_intents(id,user_id,kind,item_key,stripe_price_id,stripe_customer_id,status,stripe_subscription_id) VALUES(${intentId},${uid},'plan','plan_mid',${priceId},${customer},'completed',${subId})`;
 const intent={id:intentId,userId:uid,itemKey:'plan_mid',stripePriceId:priceId,stripeCustomerId:customer};
 assert.equal(await fulfillSaleInvoice(client,intent,invoice,false),true);
 let [before]=await pg`SELECT count(*)::int AS n,sum(amount)::int AS amount FROM studio_billing_ledger WHERE user_id=${uid} AND entry_type='grant_plan_monthly'`;assert.equal(before.n,1);assert.equal(before.amount,100);
 // Crash window: canonical grant committed, replay marker not committed. Persist stale claim.
 const payload={id:eventId,type:'invoice.paid',created:start,data:{object:invoice}};
 await pg`INSERT INTO studio_billing_pending_events(event_id,type,subscription_id,payload,state,event_created,claimed_at) VALUES(${eventId},'invoice.paid',${subId},${JSON.stringify(payload)}::jsonb,'replaying',now(),now()-interval '1 day')`;
 await pg`INSERT INTO studio_billing_stripe_events(event_id,type,livemode,outcome) VALUES(${eventId},'invoice.paid',false,'pending')`;
 await replayPendingInvoicePaid(client,subId,()=>{},false);
 const [pending]=await pg`SELECT state FROM studio_billing_pending_events WHERE event_id=${eventId}`;assert.equal(pending.state,'replayed');
 const [after]=await pg`SELECT count(*)::int AS n,sum(amount)::int AS amount FROM studio_billing_ledger WHERE user_id=${uid} AND entry_type='grant_plan_monthly'`;assert.deepEqual(after,before);assert.equal((await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${subId}`)[0].n,1);
 await replayPendingInvoicePaid(client,subId,()=>{},false);assert.equal((await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id=${uid} AND entry_type='grant_plan_monthly'`)[0].n,1);
 results.push({name:'exact old canonical invoice grant committed before replay marker, expired claim replay preserves one ledger grant and one period',pass:true,syntheticUser:uid,reads,before,after});
}finally{await pg.end({timeout:2});fs.writeFileSync('/home/sandbox/del-legacy-recovery/invoice-realpg-result.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))}
