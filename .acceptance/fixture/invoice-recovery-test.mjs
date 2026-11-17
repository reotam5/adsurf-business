import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
const root='/home/sandbox/del-recovery-v7/backend/apps';
const {sql:pg}=await import(root+'/api/dist/db/index.js');const {fulfillSaleInvoice}=await import(root+'/api/dist/node-billing/plan-sale-webhook.js');const {runRecoveryOnlyPass}=await import(root+'/api/dist/recovery-only.js');const billing=await import(root+'/api/dist/node-billing/helpers.js');let providerCalls=0;globalThis.fetch=async()=>{providerCalls++;throw Error('forbidden')};
const results=[];const uid='legacy_invoice_'+randomUUID().slice(0,8),subId='sub_'+uid,customer='cus_'+uid,priceId='price_'+uid,eventId='evt_'+uid;const saleId=randomUUID(),intentId=randomUUID();
const terms={currency:'usd',monthlyPriceCents:1000,annualMonthlyPriceCents:900,monthlyCompareCents:null,annualMonthlyCompareCents:null,monthlyCredits:100,annualMonthlyCredits:100};const start=Math.floor(Date.now()/1000)-3600;const d=new Date(start*1000);d.setUTCMonth(d.getUTCMonth()+1);const end=Math.floor(d.getTime()/1000);
const invoice={id:'in_'+uid,subscription:subId,customer,livemode:false,status:'paid',currency:'usd',amount_paid:1000,billing_reason:'subscription_create',lines:{has_more:false,data:[{price:{id:priceId},quantity:1,amount:1000,currency:'usd',period:{start,end}}]}};
const sub={id:subId,customer,livemode:false,status:'active',metadata:{userId:uid,itemKey:'plan_mid'},billing_cycle_anchor:start,items:{data:[{price:{id:priceId},quantity:1}]}};let reads=0;const client={subscriptions:{retrieve:async(id)=>{assert.equal(id,subId);reads++;return sub}}};
try{
 await pg`TRUNCATE studio_node_runs CASCADE`;await pg`DELETE FROM studio_billing_pending_events`;
 await pg`INSERT INTO "user"(id,name,email) VALUES(${uid},'Synthetic',${uid+'@invalid.test'})`;await pg`INSERT INTO studio_plan_sales(id,plan_key,version,status,terms,monthly_stripe_price_id) VALUES(${saleId},'plan_mid',${Number.parseInt(randomUUID().slice(0,7),16)},'archived',${JSON.stringify(terms)}::jsonb,${priceId})`;
 await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,stripe_subscription_id,plan_key) VALUES(${uid},${customer},${subId},'plan_mid')`;
 await pg`INSERT INTO studio_billing_checkout_intents(id,user_id,kind,item_key,stripe_price_id,stripe_customer_id,status,stripe_subscription_id) VALUES(${intentId},${uid},'plan','plan_mid',${priceId},${customer},'completed',${subId})`;
 const intent={id:intentId,userId:uid,itemKey:'plan_mid',stripePriceId:priceId,stripeCustomerId:customer};
 assert.equal(await fulfillSaleInvoice(client,intent,invoice,false),true);
 let [before]=await pg`SELECT count(*)::int AS n,sum(amount)::int AS amount FROM studio_billing_ledger WHERE user_id=${uid} AND entry_type='grant_plan_monthly'`;assert.equal(before.n,1);assert.equal(before.amount,100);
 // Crash window: canonical grant committed, replay marker not committed. Persist stale claim.
 for(let i=0;i<11;i++){const eid=eventId+'_'+i;const payload={id:eid,type:'invoice.paid',created:start,data:{object:invoice}};await pg`INSERT INTO studio_billing_pending_events(event_id,type,subscription_id,payload,state,event_created,claimed_at) VALUES(${eid},'invoice.paid',${subId},${JSON.stringify(payload)}::jsonb,'replaying',now(),now()-interval '1 day')`;await pg`INSERT INTO studio_billing_stripe_events(event_id,type,livemode,outcome) VALUES(${eid},'invoice.paid',false,'pending')`;}
 const result=await runRecoveryOnlyPass({billing,stripe:client},2);assert.equal(result.lanes.invoice.attempted,2);assert.equal(result.lanes.invoice.completed,2);assert.equal(result.lanes.invoice.remainingEligible,9);assert.equal(result.blocked,true);
 const [after]=await pg`SELECT count(*)::int AS n,sum(amount)::int AS amount FROM studio_billing_ledger WHERE user_id=${uid} AND entry_type='grant_plan_monthly'`;assert.deepEqual(after,before);assert.equal(providerCalls,0);
 results.push({test:'recursive invoice replay global cap2 processes exactly two events, nine remain, canonical grant still one, fetch0',result,reads,before,after,providerCalls});
 
}finally{await pg.end({timeout:2});fs.writeFileSync('/home/sandbox/del-recovery-v7/invoice-recovery-tests.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2))}
