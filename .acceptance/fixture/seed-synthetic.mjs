// Isolated test fixture only. Newly packaged extraction of accepted seed SQL.
// Run from candidate apps/api with candidate dependencies installed. Never use
// a reused database: the explicit empty-schema assertion prevents accidental use.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import {randomUUID} from 'node:crypto';
if(process.env.DEL_SYNTHETIC_BOOTSTRAP!=='1'||process.env.NODE_ENV!=='development')throw Error('synthetic gate');
const api=process.env.CANDIDATE_API_ROOT??process.cwd();const {sql:pg}=await import(pathToFileURL(path.join(api,'dist/db/index.js')));
const uid='synthetic_recovery_'+randomUUID(),workflow=randomUUID(),quote=randomUUID(),ticket=randomUUID(),run=randomUUID(),saleId=randomUUID(),intent=randomUUID();const sub='sub_'+uid,customer='cus_'+uid,price='price_'+uid,event='evt_'+uid;
const start=Math.floor(Date.now()/1000)-3600,d=new Date(start*1000);d.setUTCMonth(d.getUTCMonth()+1);const end=Math.floor(d.getTime()/1000);const terms={currency:'usd',monthlyPriceCents:1000,annualMonthlyPriceCents:900,monthlyCompareCents:null,annualMonthlyCompareCents:null,monthlyCredits:100,annualMonthlyCredits:100};
const subscription={id:sub,customer,livemode:false,status:'active',metadata:{userId:uid,itemKey:'plan_mid'},billing_cycle_anchor:start,items:{data:[{price:{id:price},quantity:1}]}};
const invoice={id:'in_'+uid,subscription:sub,customer,livemode:false,status:'paid',currency:'usd',amount_paid:1000,billing_reason:'subscription_create',lines:{has_more:false,data:[{price:{id:price},quantity:1,amount:1000,currency:'usd',period:{start,end}}]}};
try{
 if((await pg`SELECT count(*)::int n FROM "user"`)[0].n!==0)throw Error('fixture requires empty synthetic schema');
 await pg`INSERT INTO "user"(id,name,email) VALUES(${uid},'Synthetic',${uid+'@invalid.test'})`;
 await pg`INSERT INTO studio_workflows(id,owner_id,name,graph) VALUES(${workflow},${uid},'Synthetic','{"nodes":[],"edges":[]}'::jsonb)`;
 await pg`INSERT INTO studio_billing_quotes(id,user_id,workflow_id,node_id,model_id,kie_credits,credits,expires_at) VALUES(${quote},${uid},${workflow},'node','synthetic',2,1,now()+interval '1 day')`;
 await pg`INSERT INTO studio_billing_tickets(id,quote_id,user_id,idempotency_key,status) VALUES(${ticket},${quote},${uid},${run},'open')`;
 await pg`INSERT INTO studio_billing_lots(user_id,lot,balance) VALUES(${uid},'plan',100)`;
 await pg`INSERT INTO studio_node_runs(id,workflow_id,node_id,user_id,node_type,model_id,ticket_id,status,idempotency_key,output,llm_terminal_intent,claimed_by,claim_expires_at) VALUES(${run},${workflow},'node',${uid},'llm','synthetic',${ticket},'running',${run},${JSON.stringify({providerTerminalState:'success',text:'Synthetic retained completed answer',actualProviderCredits:2})}::jsonb,'{"outcome":"succeeded"}'::jsonb,'dead-process',now()-interval '1 hour')`;
 await pg`INSERT INTO studio_plan_sales(id,plan_key,version,status,terms,monthly_stripe_price_id) VALUES(${saleId},'plan_mid',${Number.parseInt(randomUUID().slice(0,7),16)},'archived',${JSON.stringify(terms)}::jsonb,${price})`;
 await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,stripe_subscription_id,plan_key) VALUES(${uid},${customer},${sub},'plan_mid')`;
 await pg`INSERT INTO studio_billing_checkout_intents(id,user_id,kind,item_key,stripe_price_id,stripe_customer_id,status,stripe_subscription_id) VALUES(${intent},${uid},'plan','plan_mid',${price},${customer},'completed',${sub})`;
 fs.writeFileSync(process.env.DEL_MOCK_FIXTURE_FILE??'/tmp/del-recovery-fixture.json',JSON.stringify({uid,workflow,quote,ticket,run,sub,event,invoice,subscription,intent:{id:intent,userId:uid,itemKey:'plan_mid',stripePriceId:price,stripeCustomerId:customer}},null,2));
 // Exact candidate canonical grant first, then durable unfinished replay marker.
 const {fulfillSaleInvoice}=await import(pathToFileURL(path.join(api,'dist/node-billing/plan-sale-webhook.js')));
 await fulfillSaleInvoice({subscriptions:{retrieve:async()=>structuredClone(subscription)}},{id:intent,userId:uid,itemKey:'plan_mid',stripePriceId:price,stripeCustomerId:customer},invoice,false);
 const payload={id:event,type:'invoice.paid',created:start,data:{object:invoice}};
 await pg`INSERT INTO studio_billing_pending_events(event_id,type,subscription_id,payload,state,event_created,claimed_at) VALUES(${event},'invoice.paid',${sub},${JSON.stringify(payload)}::jsonb,'replaying',now(),now()-interval '1 day')`;
 await pg`INSERT INTO studio_billing_stripe_events(event_id,type,livemode,outcome) VALUES(${event},'invoice.paid',false,'pending')`;
 console.log('SYNTHETIC_RECOVERY_FIXTURE_READY');
}finally{await pg.end({timeout:2})}
