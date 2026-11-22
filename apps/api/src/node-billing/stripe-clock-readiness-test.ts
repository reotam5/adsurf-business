import type Stripe from 'stripe';
import {appPlanChangeDeps} from './plan-change-app.js';
import {prepareUpgradeQuote,confirmUpgrade} from './plan-change-service.js';
import {prepareDowngrade,confirmDowngrade,reconcileDowngrade} from './plan-change-downgrade.js';
import {savePlanSaleDraft,publishPlanSale} from './plan-sales.js';
import {grantPlanSaleMonth} from './plan-sale-credits.js';
import {debitCredits} from './ledger.js';
import {addIntervalEnd} from './plan-change-schedule.js';

type QaUser={cookie:string};
type Input={
  stripe:Stripe;
  db:any;
  pg:any;
  qaRunId:string;
  midSaleId:string;
  midMonthPriceId:string;
  signedWebhook:(event:any)=>Promise<any>;
  resolvePlanSaleReviewHold:(holdId:string,note:string)=>Promise<any>;
  ok:(name:string,condition:boolean,extra?:string)=>void;
};

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const id=(value:any)=>typeof value==='string'?value:value?.id??null;
const invoiceSubscription=(invoice:any)=>id(invoice?.parent?.subscription_details?.subscription??invoice?.subscription);
const invoiceLinePrice=(line:any)=>id(line?.pricing?.price_details?.price??line?.price);

async function waitForClock(stripe:Stripe,clockId:string):Promise<any>{
  for(let i=0;i<120;i++){
    const clock=await stripe.testHelpers.testClocks.retrieve(clockId);
    if(clock.livemode!==false)throw new Error('Refusing a non-TEST Stripe clock');
    if(clock.status==='ready')return clock;
    if(clock.status==='internal_failure')throw new Error(`Stripe TEST clock failed: ${(clock.status_details as any)?.internal_failure?.failure_message??'unknown failure'}`);
    await sleep(1000);
  }
  throw new Error(`Stripe TEST clock ${clockId} did not become ready`);
}

async function waitForInvoicePaidEvent(stripe:Stripe,invoiceId:string,subscriptionId:string):Promise<any>{
  const floor=Math.floor(Date.now()/1000)-3600;
  for(let attempt=0;attempt<40;attempt++){
    const events=await stripe.events.list({type:'invoice.paid',created:{gte:floor},limit:100});
    const found=events.data.find((event:any)=>event.livemode===false&&event.data?.object?.id===invoiceId&&invoiceSubscription(event.data.object)===subscriptionId);
    if(found)return found;
    await sleep(1500);
  }
  throw new Error(`Stripe TEST invoice.paid event did not appear for invoice ${invoiceId} / subscription ${subscriptionId}`);
}

async function withFrozenDate<T>(nowMs:number,run:()=>Promise<T>):Promise<T>{
  const original=globalThis.Date;
  const frozen=new Proxy(original,{
    construct(target,args,newTarget){return Reflect.construct(target,args.length?args:[nowMs],newTarget)},
    get(target,property){return property==='now'?()=>nowMs:Reflect.get(target,property,target)},
  });
  globalThis.Date=frozen as DateConstructor;
  try{return await run()}finally{globalThis.Date=original;}
}

export async function runStripeClockReadinessTest(input:Input):Promise<void>{
  const {stripe,db,pg,qaRunId,midSaleId,midMonthPriceId,signedWebhook,resolvePlanSaleReviewHold,ok}=input;
  let clockId:string|null=null;
  const userId=`qa_clock_${qaRunId}`;
  const terms={currency:'usd',monthlyPriceCents:9900,annualMonthlyPriceCents:7900,monthlyCompareCents:11900,annualMonthlyCompareCents:11900,monthlyCredits:2400,annualMonthlyCredits:2400};
  try{
    // Prefer a previously published, exact TEST sale so reruns do not create duplicate
    // products/prices. The existing provider price pair must bind the same immutable sale.
    const products=await stripe.products.list({active:true,limit:100});
    const candidates:{saleId:string;created:number;month:string;year:string}[]=[];
    for(const product of products.data){
      const saleId=product.metadata?.sale_id;
      if(product.livemode!==false||product.metadata?.plan_key!=='plan_pro'||!saleId||!/^[a-f0-9-]{36}$/i.test(saleId))continue;
      const prices=await stripe.prices.list({product:product.id,active:true,limit:100});
      const month=prices.data.find(price=>price.livemode===false&&price.currency==='usd'&&price.unit_amount===9900&&price.recurring?.interval==='month'&&price.recurring.interval_count===1&&price.metadata?.sale_id===saleId&&price.metadata?.plan_key==='plan_pro'&&price.metadata?.monthly_credits==='2400');
      const year=prices.data.find(price=>price.livemode===false&&price.currency==='usd'&&price.unit_amount===94800&&price.recurring?.interval==='year'&&price.recurring.interval_count===1&&price.metadata?.sale_id===saleId&&price.metadata?.plan_key==='plan_pro'&&price.metadata?.monthly_credits==='2400');
      if(month&&year)candidates.push({saleId,created:product.created,month:month.id,year:year.id});
    }
    const reusable=candidates.sort((a,b)=>b.created-a.created)[0];
    let proSaleId:string,proMonthPriceId:string,proYearPriceId:string;
    if(reusable){
      const draft=await savePlanSaleDraft('plan_pro',terms);
      await pg`UPDATE studio_plan_sales SET status='archived',updated_at=now() WHERE plan_key='plan_pro' AND status='published'`;
      const rebound=await pg`UPDATE studio_plan_sales SET id=${reusable.saleId}::uuid,status='published',monthly_stripe_price_id=${reusable.month},annual_stripe_price_id=${reusable.year},published_at=coalesce(published_at,now()),updated_at=now() WHERE id=${String(draft.id)}::uuid AND status='draft' RETURNING id`;
      if(String(rebound[0]?.id)!==reusable.saleId)throw new Error('Could not bind the reusable Pro TEST sale');
      proSaleId=reusable.saleId;proMonthPriceId=reusable.month;proYearPriceId=reusable.year;
    }else{
      const draft=await savePlanSaleDraft('plan_pro',terms);
      const publication=await publishPlanSale(stripe,'plan_pro',String(draft.id));
      proSaleId=String(publication.sale.id);proMonthPriceId=String(publication.sale.monthly_stripe_price_id);proYearPriceId=String(publication.sale.annual_stripe_price_id);
    }
    const [midSale]=await pg`SELECT annual_stripe_price_id FROM studio_plan_sales WHERE id=${midSaleId}::uuid AND status='published' AND plan_key='plan_mid'`;
    const midAnnualPriceId=String(midSale?.annual_stripe_price_id??'');
    if(!midAnnualPriceId)throw new Error('Published Mid TEST annual price is missing');
    const [proMonth,proYear,midMonth,midYearPrice]=await Promise.all([
      stripe.prices.retrieve(proMonthPriceId),stripe.prices.retrieve(proYearPriceId),stripe.prices.retrieve(midMonthPriceId),stripe.prices.retrieve(midAnnualPriceId),
    ]);
    ok('C1 clock fixture uses active TEST-only canonical USD prices for Pro and Mid annual/monthly terms',proMonth.livemode===false&&proMonth.active&&proMonth.currency==='usd'&&proMonth.unit_amount===9900&&proYear.livemode===false&&proYear.active&&proYear.currency==='usd'&&proYear.unit_amount===94800&&midMonth.livemode===false&&midMonth.active&&midMonth.currency==='usd'&&midMonth.unit_amount===4900&&midMonth.metadata?.sale_id===midSaleId&&midMonth.metadata?.plan_key==='plan_mid'&&midYearPrice.livemode===false&&midYearPrice.active&&midYearPrice.currency==='usd'&&midYearPrice.unit_amount===46800&&midYearPrice.recurring?.interval==='year'&&midYearPrice.metadata?.sale_id===midSaleId&&midYearPrice.metadata?.plan_key==='plan_mid');

    const clock=await stripe.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000)-120,name:`AdSurf BIL QA ${qaRunId}`});
    if(clock.livemode!==false)throw new Error('Refusing a non-TEST Stripe clock');
    clockId=clock.id;
    await waitForClock(stripe,clock.id);
    const customer=await stripe.customers.create({email:`adsurf.qa.clock.${qaRunId}@example.com`,name:'AdSurf TEST Clock Buyer',test_clock:clock.id,metadata:{userId}}, {idempotencyKey:`adsurf-bil-qa:${qaRunId}:customer`});
    if(customer.livemode!==false||id(customer.test_clock)!==clock.id)throw new Error('Stripe TEST clock customer binding did not match');
    const paymentMethod=await stripe.paymentMethods.create({type:'card',card:{token:'tok_visa'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:payment-method`});
    if(paymentMethod.livemode!==false||paymentMethod.type!=='card')throw new Error('Stripe TEST payment method was not a test card');
    await stripe.paymentMethods.attach(paymentMethod.id,{customer:customer.id});
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:paymentMethod.id}});
    const user=await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${userId},'TEST Clock Buyer',${`adsurf.qa.clock.${qaRunId}@example.com`},true) RETURNING id`;
    if(!user[0])throw new Error('Could not seed the isolated TEST clock buyer');
    const subscription=await stripe.subscriptions.create({
      customer:customer.id,items:[{price:proYearPriceId}],default_payment_method:paymentMethod.id,
      payment_behavior:'error_if_incomplete',collection_method:'charge_automatically',
      automatic_tax:{enabled:false},metadata:{userId,itemKey:'plan_pro'},
    },{idempotencyKey:`adsurf-bil-qa:${qaRunId}:annual-subscription`});
    const paidSub=await stripe.subscriptions.retrieve(subscription.id,{expand:['latest_invoice','default_payment_method','items.data.price']});
    const initialInvoice=typeof paidSub.latest_invoice==='string'?await stripe.invoices.retrieve(paidSub.latest_invoice):paidSub.latest_invoice;
    const paidItem=paidSub.items.data[0];
    if(paidSub.livemode!==false||paidSub.status!=='active'||paidSub.collection_method!=='charge_automatically'||paidSub.metadata?.userId!==userId||id(paidSub.customer)!==customer.id||id(paidSub.default_payment_method)!==paymentMethod.id||paidItem.price.id!==proYearPriceId||initialInvoice?.status!=='paid'||initialInvoice?.amount_paid!==94800||initialInvoice?.currency!=='usd')throw new Error(`Stripe TEST annual clock subscription did not activate from a paid $948 invoice: ${subscription.id}`);
    const start=Number(paidItem.current_period_start),end=Number(paidItem.current_period_end);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start||paidSub.billing_cycle_anchor!==start)throw new Error('Stripe TEST annual clock period is invalid');
    await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,plan_key,stripe_subscription_id,plan_current_period_end) VALUES(${userId},${customer.id},'plan_pro',${paidSub.id},${new Date(end*1000).toISOString()}::timestamp)`;
    await pg`INSERT INTO studio_billing_checkout_intents(user_id,item_key,kind,status,stripe_customer_id,stripe_price_id,stripe_subscription_id) VALUES(${userId},'plan_pro','plan','completed',${customer.id},${proYearPriceId},${paidSub.id})`;
    const proSale=await pg`SELECT id FROM studio_plan_sales WHERE id=${proSaleId}::uuid AND plan_key='plan_pro' AND status='published'`;
    if(!proSale[0])throw new Error('Original Pro TEST sale was not available in the disposable catalog');
    const initialEvent=await waitForInvoicePaidEvent(stripe,String(initialInvoice?.id??''),paidSub.id);
    const initialResult=await withFrozenDate(start*1000,()=>signedWebhook(initialEvent));
    const initialReplay=await withFrozenDate(start*1000,()=>signedWebhook(initialEvent));
    const [initialBinding]=await pg`SELECT billing_interval,amount_minor,stripe_price_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${paidSub.id}`;
    const [initialGrant]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
    const [initialLot]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    ok('C2 Stripe TEST Clock annual $948 invoice binds the original Pro sale and grants exactly 2,400 initial credits',initialInvoice?.status==='paid'&&paidSub.test_clock===clock.id&&initialResult.statusCode===200&&initialBinding?.billing_interval==='year'&&Number(initialBinding?.amount_minor)===94800&&initialBinding?.stripe_price_id===proYearPriceId&&Number(initialGrant?.n)===1&&Number(initialGrant?.amount)===2400&&Number(initialLot?.balance)===2400&&initialReplay.statusCode===200&&initialReplay.json().duplicate===true,`subscription=${paidSub.id} invoice=${initialInvoice.id} event=${initialEvent.id}`);

    // A separate annual Mid subscription reaches paid-through expiry without a plan
    // change. This proves the credit issuer stops at expiry independently of C5's
    // annual-to-monthly transition.
    const expiryUserId=`${userId}_expiry`;
    const expiryEmail=`adsurf.qa.clock.expiry.${qaRunId}@example.com`;
    const expiryCustomer=await stripe.customers.create({email:expiryEmail,name:'AdSurf TEST Annual Expiry Buyer',test_clock:clock.id,metadata:{userId:expiryUserId}}, {idempotencyKey:`adsurf-bil-qa:${qaRunId}:expiry-customer`});
    const expiryPaymentMethod=await stripe.paymentMethods.create({type:'card',card:{token:'tok_visa'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:expiry-payment-method`});
    if(expiryCustomer.livemode!==false||id(expiryCustomer.test_clock)!==clock.id||expiryPaymentMethod.livemode!==false)throw new Error('Stripe annual-expiry fixture escaped TEST Clock isolation');
    await stripe.paymentMethods.attach(expiryPaymentMethod.id,{customer:expiryCustomer.id});
    await stripe.customers.update(expiryCustomer.id,{invoice_settings:{default_payment_method:expiryPaymentMethod.id}});
    const expiryUser=await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${expiryUserId},'TEST Annual Expiry Buyer',${expiryEmail},true) RETURNING id`;
    if(!expiryUser[0])throw new Error('Could not seed the isolated annual-expiry TEST buyer');
    const expirySubscription=await stripe.subscriptions.create({
      customer:expiryCustomer.id,items:[{price:midAnnualPriceId}],default_payment_method:expiryPaymentMethod.id,
      payment_behavior:'error_if_incomplete',collection_method:'charge_automatically',
      automatic_tax:{enabled:false},metadata:{userId:expiryUserId,itemKey:'plan_mid'},
    },{idempotencyKey:`adsurf-bil-qa:${qaRunId}:annual-expiry-subscription`});
    const expirySub=await stripe.subscriptions.retrieve(expirySubscription.id,{expand:['latest_invoice','items.data.price']});
    const expiryInvoice=typeof expirySub.latest_invoice==='string'?await stripe.invoices.retrieve(expirySub.latest_invoice):expirySub.latest_invoice;
    const expiryItem=expirySub.items.data[0];
    const expiryStart=Number(expiryItem.current_period_start),expiryEnd=Number(expiryItem.current_period_end);
    if(expirySub.livemode!==false||expirySub.status!=='active'||expirySub.metadata?.userId!==expiryUserId||id(expirySub.customer)!==expiryCustomer.id||expiryItem.price.id!==midAnnualPriceId||expiryInvoice?.status!=='paid'||expiryInvoice?.amount_paid!==46800||expiryStart!==start||expiryEnd!==end)throw new Error(`Stripe TEST annual-expiry subscription did not match the canonical $468 period: ${expirySub.id}`);
    await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,plan_key,stripe_subscription_id,plan_current_period_end) VALUES(${expiryUserId},${expiryCustomer.id},'plan_mid',${expirySub.id},${new Date(end*1000).toISOString()}::timestamp)`;
    await pg`INSERT INTO studio_billing_checkout_intents(user_id,item_key,kind,status,stripe_customer_id,stripe_price_id,stripe_subscription_id) VALUES(${expiryUserId},'plan_mid','plan','completed',${expiryCustomer.id},${midAnnualPriceId},${expirySub.id})`;
    const expiryPaidEvent=await waitForInvoicePaidEvent(stripe,String(expiryInvoice?.id??''),expirySub.id);
    const expiryInitial=await withFrozenDate(start*1000,()=>signedWebhook(expiryPaidEvent));
    const expiryReplay=await withFrozenDate(start*1000,()=>signedWebhook(expiryPaidEvent));
    const [expiryGrant]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${expiryUserId} AND entry_type='grant_plan_monthly'`;
    const [expiryLot]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${expiryUserId} AND lot='plan'`;
    await stripe.subscriptions.update(expirySub.id,{cancel_at_period_end:true},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:cancel-at-expiry`});
    const cancellation=await stripe.subscriptions.retrieve(expirySub.id);
    ok('C2a Stripe TEST annual $468 subscription records the original Mid sale and queues paid-through expiry',expiryInitial.statusCode===200&&expiryReplay.statusCode===200&&expiryReplay.json().duplicate===true&&Number(expiryGrant?.n)===1&&Number(expiryGrant?.amount)===1100&&Number(expiryLot?.balance)===1100&&cancellation.cancel_at_period_end===true&&expirySub.status==='active'&&expirySub.billing_cycle_anchor===expiryStart,`subscription=${expirySub.id} invoice=${expiryInvoice.id} event=${expiryPaidEvent.id}`);

    process.env.STUDIO_PLAN_CHANGES_ENABLED='1';
    process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED='1';
    const {getCurrentBillingCatalog}=await import('./current-checkout.js');
    const deps=appPlanChangeDeps(stripe,{expectedLivemode:async()=>false,fulfillmentReady:()=>true});
    const key=`qa-clock-${qaRunId}-year-to-month`;
    const request=await prepareDowngrade(deps,userId,key,'plan_mid','month');
    let scheduleCreateWrites=0,scheduleUpdateWrites=0,loseScheduleUpdateResponse=true;
    const scheduleClient=new Proxy(stripe.subscriptionSchedules as any,{
      get(target,property){
        if(property==='create')return async(...args:any[])=>{scheduleCreateWrites++;await target.create(...args);throw new Error('QA injected lost schedule-create response after provider commit')};
        if(property==='update')return async(...args:any[])=>{scheduleUpdateWrites++;const accepted=await target.update(...args);if(loseScheduleUpdateResponse){loseScheduleUpdateResponse=false;throw new Error('QA injected lost schedule-update response after provider commit')}return accepted};
        const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;
      },
    });
    const lostCreateClient=new Proxy(stripe as any,{
      get(target,property){if(property==='subscriptionSchedules')return scheduleClient;const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;},
    });
    const firstAttempt=await confirmDowngrade({...deps,client:lostCreateClient},userId,String(request.id));
    const [heldAfterLostCreate]=await pg`SELECT status,schedule_id,schedule_create_sent_at FROM studio_plan_change_requests WHERE id=${String(request.id)}::uuid`;
    // Reuse the instrumented client through reconciliation so both the recovered
    // schedule update and any accidental repeat create are counted in this assertion.
    const recoveryDeps={...deps,client:lostCreateClient};
    const updateRecovery=await reconcileDowngrade(recoveryDeps,userId,String(request.id));
    const [heldAfterLostUpdate]=await pg`SELECT status,schedule_id,schedule_update_sent_at FROM studio_plan_change_requests WHERE id=${String(request.id)}::uuid`;
    const result=await reconcileDowngrade(recoveryDeps,userId,String(request.id));
    const writesBeforeReplay={create:scheduleCreateWrites,update:scheduleUpdateWrites};
    const scheduleReplay=await reconcileDowngrade(recoveryDeps,userId,String(request.id));
    ok('C3a lost TEST schedule-create and schedule-update responses recover without repeating either provider write',firstAttempt.status==='held'&&heldAfterLostCreate?.status==='held'&&!heldAfterLostCreate?.schedule_id&&!!heldAfterLostCreate?.schedule_create_sent_at&&updateRecovery.status==='held'&&heldAfterLostUpdate?.status==='held'&&!!heldAfterLostUpdate?.schedule_id&&!!heldAfterLostUpdate?.schedule_update_sent_at&&result.status==='scheduled'&&scheduleCreateWrites===1&&scheduleUpdateWrites===1&&scheduleReplay.status==='scheduled'&&scheduleCreateWrites===writesBeforeReplay.create&&scheduleUpdateWrites===writesBeforeReplay.update,JSON.stringify({firstAttempt:firstAttempt.status,createHeld:heldAfterLostCreate?.status,updateRecovery:updateRecovery.status,updateHeld:heldAfterLostUpdate?.status,attached:heldAfterLostUpdate?.schedule_id,recovered:result.status,replay:scheduleReplay.status,createWrites:scheduleCreateWrites,updateWrites:scheduleUpdateWrites}));
    const [scheduled]=await pg`SELECT status,schedule_id,schedule_payload FROM studio_plan_change_requests WHERE id=${String(request.id)}::uuid`;
    const schedule=await stripe.subscriptionSchedules.retrieve(String(scheduled?.schedule_id));
    const unchanged=await stripe.subscriptions.retrieve(paidSub.id);
    const invoicesBefore=await stripe.invoices.list({subscription:paidSub.id,limit:100});
    const currentCatalog=await getCurrentBillingCatalog({id:userId});
    const targetRow=currentCatalog.plans?.find((plan:any)=>plan.key==='plan_mid');
    const targetPhase:any=schedule.phases?.[1],targetItem:any=targetPhase?.items?.[0],targetEnd=addIntervalEnd(end,'month');
    const c3={scheduled:result.status==='scheduled',effectiveAt:result.effectiveAt,row:scheduled?.status,livemode:schedule.livemode,scheduleStatus:schedule.status,endBehavior:schedule.end_behavior,currentEnd:schedule.current_phase?.end_date,targetStart:targetPhase?.start_date,targetEnd:targetPhase?.end_date,expectedTargetEnd:targetEnd,targetInterval:targetPhase?.duration?.interval,priceId:id(targetItem?.price),expectedPriceId:midMonthPriceId,credits:midMonth.metadata?.monthly_credits,proration:schedule.phases?.map((phase:any)=>phase.proration_behavior),currentPrice:id(unchanged.items.data[0].price),invoiceBefore:invoicesBefore.data.length,targetCatalog:{available:targetRow?.available,credits:targetRow?.creditsPerMonth,month:targetRow?.intervals?.month?.amountMinor}};
    ok('C3 schedule update has exact monthly price, credits, boundary, and release with no immediate payment',result.status==='scheduled'&&result.effectiveAt===end&&scheduled?.status==='scheduled'&&schedule.livemode===false&&schedule.status==='active'&&schedule.end_behavior==='release'&&schedule.current_phase?.end_date===end&&targetPhase?.start_date===end&&targetPhase?.end_date===targetEnd&&id(targetItem?.price)===midMonthPriceId&&Number(midMonth.metadata?.monthly_credits)===1100&&schedule.phases?.every((phase:any)=>phase.proration_behavior==='none')&&id(unchanged.items.data[0].price)===proYearPriceId&&id(unchanged.latest_invoice)===id(paidSub.latest_invoice)&&invoicesBefore.data.length===1&&targetRow?.available===true&&targetRow?.creditsPerMonth===1100&&targetRow?.intervals?.month?.amountMinor===4900&&targetRow?.intervals?.month?.monthlyCredits===1100,JSON.stringify(c3));
    if(result.status!=='scheduled'||!scheduled?.schedule_id)throw new Error('Stripe TEST downgrade did not reach a verified scheduled state');
    const [beforeBinding]=await pg`SELECT plan_key,billing_interval,stripe_price_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${paidSub.id}`;
    ok('C4 before the boundary, current plan/catalog and immutable purchase remain annual Pro',beforeBinding?.plan_key==='plan_pro'&&beforeBinding?.billing_interval==='year'&&beforeBinding?.stripe_price_id===proYearPriceId&&currentCatalog.plans?.some((plan:any)=>plan.key==='plan_pro'&&plan.creditsPerMonth===2400&&plan.intervals?.year?.amountMinor===94800));

    const advance=async(target:number)=>{
      let ready=await stripe.testHelpers.testClocks.retrieve(clock.id);
      if(ready.livemode!==false||ready.status!=='ready')throw new Error('TEST clock was not ready before advance');
      if(target<=ready.frozen_time)throw new Error('TEST clock target must be later than the current frozen time');
      // The subscription schedule contains a monthly target phase, so Stripe limits each
      // advance to two monthly intervals even while the current phase is annual.
      const oneMonth=28*24*60*60;
      while(ready.frozen_time<target){
        const step=Math.min(target,ready.frozen_time+oneMonth);
        await stripe.testHelpers.testClocks.advance(clock.id,{frozen_time:step});
        ready=await waitForClock(stripe,clock.id);
        if(ready.frozen_time!==step)throw new Error(`TEST clock stopped at ${ready.frozen_time}, expected ${step}`);
      }
      return ready;
    };
    let monthStart=start;
    let midYearOk=false;
    let cadenceOk=true;
    let spentBalanceResetOk=false;
    const cadenceEvidence:any[]=[];
    for(let month=1;month<=11;month++){
      monthStart=addIntervalEnd(monthStart,'month');
      await advance(monthStart+1);
      const proGrant=await withFrozenDate(monthStart*1000,()=>grantPlanSaleMonth(userId,paidSub.id));
      const proReplay=await withFrozenDate(monthStart*1000,()=>grantPlanSaleMonth(userId,paidSub.id));
      const expiryMonthGrant=await withFrozenDate(monthStart*1000,()=>grantPlanSaleMonth(expiryUserId,expirySub.id));
      const expiryMonthReplay=await withFrozenDate(monthStart*1000,()=>grantPlanSaleMonth(expiryUserId,expirySub.id));
      const [proPeriods]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${paidSub.id}`;
      const [expiryPeriods]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${expirySub.id}`;
      const [proBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
      const [expiryBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${expiryUserId} AND lot='plan'`;
      const expectedPeriods=month+1;
      const monthOk=proGrant.applied===true&&proGrant.periodStart?.getTime()===monthStart*1000&&proReplay.applied===false&&proReplay.reason==='already_granted'&&expiryMonthGrant.applied===true&&expiryMonthGrant.periodStart?.getTime()===monthStart*1000&&expiryMonthReplay.applied===false&&expiryMonthReplay.reason==='already_granted'&&Number(proPeriods?.n)===expectedPeriods&&Number(expiryPeriods?.n)===expectedPeriods&&Number(proBalance?.balance)===2400&&Number(expiryBalance?.balance)===1100;
      cadenceOk=cadenceOk&&monthOk;
      cadenceEvidence.push({month,ok:monthOk,proPeriods:proPeriods?.n,expiryPeriods:expiryPeriods?.n,proBalance:proBalance?.balance,expiryBalance:expiryBalance?.balance});
      if(month===1){
        const [proSpend,expirySpend]=await Promise.all([
          db.transaction((tx:any)=>debitCredits(tx,userId,{amount:800,entryType:'generation',idempotencyKey:`qa-clock:${qaRunId}:pro-leftover-spend`,lotOrder:['plan']})),
          db.transaction((tx:any)=>debitCredits(tx,expiryUserId,{amount:300,entryType:'generation',idempotencyKey:`qa-clock:${qaRunId}:mid-leftover-spend`,lotOrder:['plan']})),
        ]);
        const [proSpentBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
        const [midSpentBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${expiryUserId} AND lot='plan'`;
        if(!proSpend.applied||!expirySpend.applied||Number(proSpentBalance?.balance)!==1600||Number(midSpentBalance?.balance)!==800)throw new Error('Clock cadence fixture failed to spend positive plan-credit leftovers before renewal');
        cadenceEvidence[cadenceEvidence.length-1].spent={pro:proSpentBalance?.balance,mid:midSpentBalance?.balance};
      }
      if(month===2)spentBalanceResetOk=monthOk&&Number(proBalance?.balance)===2400&&Number(expiryBalance?.balance)===1100;
      if(month===6){
        const midPro=await stripe.subscriptions.retrieve(paidSub.id);
        const midExpiry=await stripe.subscriptions.retrieve(expirySub.id);
        midYearOk=midPro.status==='active'&&id(midPro.items.data[0].price)===proYearPriceId&&midExpiry.status==='active'&&id(midExpiry.items.data[0].price)===midAnnualPriceId&&monthOk&&Number(proPeriods?.n)===7&&Number(expiryPeriods?.n)===7;
        ok('C4a at mid-year, both annual TEST subscriptions remain paid and have exactly seven credit periods',midYearOk,JSON.stringify(cadenceEvidence[cadenceEvidence.length-1]));
      }
    }
    ok('C4b annual TEST subscriptions replace spent positive leftovers on the next paid month and grant every remaining period once',cadenceOk&&spentBalanceResetOk&&Number(cadenceEvidence.at(-1)?.proPeriods)===12&&Number(cadenceEvidence.at(-1)?.expiryPeriods)===12&&Number(cadenceEvidence.at(-1)?.proBalance)===2400&&Number(cadenceEvidence.at(-1)?.expiryBalance)===1100,JSON.stringify(cadenceEvidence));

    const findPaidTargetEvent=async(periodStart:number)=>{
      for(let attempt=0;attempt<40;attempt++){
        // Stripe event `created` is wall-clock time even when the invoice period is
        // advanced by a Test Clock. Search recent TEST events, then bind by subscription
        // and exact provider billing-period start.
        const events=await stripe.events.list({type:'invoice.paid',created:{gte:Math.floor(Date.now()/1000)-3600},limit:100});
        const found=events.data.find((event:any)=>{
          if(event.livemode!==false)return false;
          const invoice=event.data?.object;
          return invoiceSubscription(invoice)===paidSub.id&&invoice?.status==='paid'&&(invoice.lines?.data??[]).some((line:any)=>invoiceLinePrice(line)===midMonthPriceId&&Number(line.period?.start)===periodStart);
        });
        if(found)return found;
        await sleep(1500);
      }
      throw new Error(`No paid TEST invoice event for target price ${midMonthPriceId} at ${periodStart}`);
    };
    // Stripe creates the invoice at the phase boundary and auto-finalizes/attempts it
    // after the standard one-hour invoice window, so the clock advances through that
    // window before we expect a paid event.
    const boundaryTarget=end+3600+1;
    await advance(boundaryTarget);
    const expiredEvents=await stripe.events.list({type:'customer.subscription.deleted',created:{gte:Math.floor(Date.now()/1000)-3600},limit:100});
    const expiryDeletedEvent=expiredEvents.data.find((event:any)=>event.livemode===false&&event.data?.object?.id===expirySub.id);
    if(!expiryDeletedEvent)throw new Error(`Stripe TEST annual cancellation did not emit customer.subscription.deleted for ${expirySub.id}`);
    const expiryEndedSub=await stripe.subscriptions.retrieve(expirySub.id);
    const expiryResult=await withFrozenDate(end*1000,()=>signedWebhook(expiryDeletedEvent));
    const expiryEventReplay=await withFrozenDate(end*1000,()=>signedWebhook(expiryDeletedEvent));
    const expiryAtBoundary=await withFrozenDate(end*1000,()=>grantPlanSaleMonth(expiryUserId,expirySub.id));
    const expiryAfterBoundary=await withFrozenDate((end+1)*1000,()=>grantPlanSaleMonth(expiryUserId,expirySub.id));
    const [expiredPeriods]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${expirySub.id}`;
    const [expiredLot]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${expiryUserId} AND lot='plan'`;
    const [expiredCustomer]=await pg`SELECT plan_key,stripe_subscription_id,plan_current_period_end FROM studio_billing_customers WHERE user_id=${expiryUserId}`;
    const expiryInvoices=await stripe.invoices.list({subscription:expirySub.id,limit:100});
    ok('C4c exact paid-through expiry cancels annual Mid, issues no 13th credit period, and preserves only the original paid invoice',expiryEndedSub.status==='canceled'&&expiryResult.statusCode===200&&expiryEventReplay.statusCode===200&&expiryEventReplay.json().duplicate===true&&expiryAtBoundary.applied===false&&expiryAfterBoundary.applied===false&&['inactive_or_unbound','outside_paid_period'].includes(String(expiryAtBoundary.reason))&&['inactive_or_unbound','outside_paid_period'].includes(String(expiryAfterBoundary.reason))&&Number(expiredPeriods?.n)===12&&Number(expiredLot?.balance)===1100&&!expiredCustomer?.plan_key&&!expiredCustomer?.stripe_subscription_id&&!expiredCustomer?.plan_current_period_end&&expiryInvoices.data.length===1&&expiryInvoices.data[0].status==='paid'&&expiryInvoices.data[0].amount_paid===46800,`subscription=${expirySub.id} deleted_event=${expiryDeletedEvent.id} at=${expiryAtBoundary.reason} after=${expiryAfterBoundary.reason}`);
    const delayedInvoiceEvent={...expiryPaidEvent,id:`evt_qa_late_invoice_${qaRunId}`,created:end+1};
    const delayedInvoiceReplay=await withFrozenDate((end+1)*1000,()=>signedWebhook(delayedInvoiceEvent));
    const [lateInvoiceEventState]=await pg`SELECT outcome,detail FROM studio_billing_stripe_events WHERE event_id=${delayedInvoiceEvent.id}`;
    const [periodsAfterDelayedInvoice]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${expirySub.id}`;
    const [bindingAfterDelayedInvoice]=await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${expirySub.id} AND user_id=${expiryUserId}`;
    ok('C4d the original invoice under a distinct late event ID is rejected after expiry without extending paid-through or granting a 13th period',delayedInvoiceReplay.statusCode===200&&delayedInvoiceReplay.json().duplicate!==true&&lateInvoiceEventState?.outcome==='skipped'&&lateInvoiceEventState?.detail==='sale_invoice_mismatch'&&Number(periodsAfterDelayedInvoice?.n)===12&&new Date(bindingAfterDelayedInvoice?.paid_through).getTime()===end*1000,JSON.stringify({event:delayedInvoiceEvent.id,outcome:lateInvoiceEventState?.outcome,detail:lateInvoiceEventState?.detail,periods:periodsAfterDelayedInvoice?.n,paidThrough:bindingAfterDelayedInvoice?.paid_through}));
    const boundarySub=await stripe.subscriptions.retrieve(paidSub.id,{expand:['latest_invoice','items.data.price']});
    const boundarySchedule=await stripe.subscriptionSchedules.retrieve(String(scheduled.schedule_id));
    const boundaryEvent=await findPaidTargetEvent(end);
    const boundaryInvoice=boundaryEvent.data.object as any;
    const boundaryLine=(boundaryInvoice.lines?.data??[]).find((line:any)=>invoiceLinePrice(line)===midMonthPriceId&&Number(line.period?.start)===end);
    const actualReason=String(boundaryInvoice.billing_reason??'');
    if(!['subscription_cycle','subscription_update'].includes(actualReason))throw new Error(`Unexpected Stripe TEST boundary billing_reason: ${actualReason}`);
    ok('C5 Stripe TEST Clock boundary produced a paid target-price invoice and provider price flip',boundarySub.livemode===false&&boundarySub.status==='active'&&id(boundarySub.schedule)===String(scheduled.schedule_id)&&id(boundarySub.items.data[0].price)===midMonthPriceId&&boundarySchedule.status==='active'&&boundarySchedule.current_phase?.start_date===end&&boundaryEvent.livemode===false&&boundaryInvoice.status==='paid'&&boundaryInvoice.currency==='usd'&&boundaryInvoice.amount_paid===4900&&boundaryLine?.amount===4900&&boundaryLine?.period?.start===end,`billing_reason=${actualReason} invoice=${boundaryInvoice.id} event=${boundaryEvent.id} schedule=${boundarySchedule.id}`);
    const boundaryMs=end*1000;
    await withFrozenDate(boundaryMs,()=>signedWebhook(boundaryEvent));
    const boundaryReplay=await withFrozenDate(boundaryMs,()=>signedWebhook(boundaryEvent));
    const [requestAfterBoundary]=await pg`SELECT status,invoice_id FROM studio_plan_change_requests WHERE id=${String(request.id)}::uuid`;
    const [currentAfterBoundary]=await pg`SELECT plan_key FROM studio_billing_customers WHERE user_id=${userId}`;
    const [currentVersion]=await pg`SELECT version,plan_key,billing_interval,stripe_price_id,provider_invoice_id FROM studio_plan_current_bindings WHERE subscription_id=${paidSub.id} AND user_id=${userId} ORDER BY version DESC LIMIT 1`;
    const [originalAfterBoundary]=await pg`SELECT plan_key,billing_interval,stripe_price_id,amount_minor FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${paidSub.id}`;
    const [boundaryGrants]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
    const [boundaryLot]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    const boundaryCatalog=await getCurrentBillingCatalog({id:userId});
    const c6={requestStatus:requestAfterBoundary?.status,requestInvoice:requestAfterBoundary?.invoice_id,currentPlan:currentAfterBoundary?.plan_key,version:currentVersion?.version,versionPlan:currentVersion?.plan_key,versionInterval:currentVersion?.billing_interval,versionPrice:currentVersion?.stripe_price_id,versionInvoice:currentVersion?.provider_invoice_id,originalPlan:originalAfterBoundary?.plan_key,originalInterval:originalAfterBoundary?.billing_interval,originalPrice:originalAfterBoundary?.stripe_price_id,originalAmount:originalAfterBoundary?.amount_minor,grantCount:boundaryGrants?.n,grantSum:boundaryGrants?.amount,balance:boundaryLot?.balance,duplicate:boundaryReplay.json().duplicate};
    ok('C6 signed TEST boundary event finalizes one version, keeps original purchase immutable, and resets to 1,100 credits',requestAfterBoundary?.status==='finalized'&&requestAfterBoundary?.invoice_id===boundaryInvoice.id&&currentAfterBoundary?.plan_key==='plan_mid'&&Number(currentVersion?.version)===1&&currentVersion?.plan_key==='plan_mid'&&currentVersion?.billing_interval==='month'&&currentVersion?.stripe_price_id===midMonthPriceId&&currentVersion?.provider_invoice_id===boundaryInvoice.id&&originalAfterBoundary?.plan_key==='plan_pro'&&originalAfterBoundary?.billing_interval==='year'&&originalAfterBoundary?.stripe_price_id===proYearPriceId&&Number(originalAfterBoundary?.amount_minor)===94800&&Number(boundaryGrants?.n)===13&&Number(boundaryLot?.balance)===1100&&boundaryReplay.statusCode===200&&boundaryReplay.json().duplicate===true&&boundaryCatalog.plans?.some((plan:any)=>plan.key==='plan_mid'&&plan.creditsPerMonth===1100&&plan.intervals?.month?.amountMinor===4900),`event=${boundaryEvent.id} reason=${actualReason} ${JSON.stringify(c6)}`);
    console.log(`TEST CLOCK evidence clock=${clock.id} subscription=${paidSub.id} schedule=${boundarySchedule.id} boundary=${end} invoice=${boundaryInvoice.id} event=${boundaryEvent.id} reason=${actualReason}`);
    if(requestAfterBoundary?.status!=='finalized')throw new Error(`TEST boundary event did not finalize the downgrade (billing_reason=${actualReason})`);

    const monthlyEnd=Number(boundarySub.items.data[0].current_period_end);
    await advance(monthlyEnd+3600+1);
    const releaseSub=await stripe.subscriptions.retrieve(paidSub.id,{expand:['items.data.price']});
    const releasedSchedule=await stripe.subscriptionSchedules.retrieve(String(scheduled.schedule_id));
    const releaseEvent=await findPaidTargetEvent(monthlyEnd);
    const releaseInvoice=releaseEvent.data.object as any;
    const releaseMs=monthlyEnd*1000;
    const releaseResult=await withFrozenDate(releaseMs,()=>signedWebhook(releaseEvent));
    const replayResult=await withFrozenDate(releaseMs,()=>signedWebhook(releaseEvent));
    const [allVersions]=await pg`SELECT count(*)::int AS n FROM studio_plan_current_bindings WHERE subscription_id=${paidSub.id} AND user_id=${userId}`;
    const [allPeriods]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${paidSub.id}`;
    const [finalLot]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    ok('C7 one target month later the schedule releases, renews at Mid monthly, and keeps one current version',releasedSchedule.livemode===false&&releasedSchedule.status==='released'&&releaseSub.status==='active'&&!releaseSub.schedule&&id(releaseSub.items.data[0].price)===midMonthPriceId&&releaseInvoice.status==='paid'&&releaseInvoice.billing_reason==='subscription_cycle'&&releaseInvoice.amount_paid===4900&&releaseResult.statusCode===200&&replayResult.statusCode===200&&replayResult.json().duplicate===true&&Number(allVersions?.n)===1&&Number(allPeriods?.n)===14&&Number(finalLot?.balance)===1100,`billing_reason=${releaseInvoice.billing_reason} schedule_status=${releasedSchedule.status} invoice=${releaseInvoice.id} event=${releaseEvent.id} periods=${allPeriods?.n}`);
    console.log(`TEST CLOCK release evidence schedule=${releasedSchedule.id} status=${releasedSchedule.status} invoice=${releaseInvoice.id} event=${releaseEvent.id}`);

    const upgradeClock=await stripe.testHelpers.testClocks.retrieve(clock.id);
    if(upgradeClock.livemode!==false||upgradeClock.status!=='ready')throw new Error('TEST Clock was not ready for upgrade checks');
    const upgradeNow=Number(upgradeClock.frozen_time);
    const upgradeDeps=appPlanChangeDeps(stripe,{now:()=>upgradeNow,expectedLivemode:async()=>false,fulfillmentReady:()=>true});
    const [packBeforeUpgrades]=await pg`SELECT coalesce(sum(balance),0)::int AS balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='pack'`;
    const runProviderUpgrade=async(input:{requestKey:string;targetPlan:string;targetInterval:'month'|'year';targetPriceId:string;expectedVersion:number;expectedPlan:string;expectedInterval:'month'|'year';expectedAmount:number;expectedCredits:number;kind:'cross-tier'|'same-plan interval';expectTopup:boolean;injectLostUpdateResponse?:boolean})=>{
      const prepared=await prepareUpgradeQuote(upgradeDeps,userId,input.requestKey,input.targetPlan,input.targetInterval);
      const snapshot=prepared.change_snapshot as any;
      const quote=prepared.provider_quote as any;
      const quoteAmount=Number(quote?.amountDueMinor);
      if(!Number.isSafeInteger(quoteAmount)||quoteAmount<0||quote?.subscriptionId!==paidSub.id||quote?.targetPriceId!==input.targetPriceId)throw new Error(`Stripe TEST ${input.kind} quote did not bind exact provider target: ${JSON.stringify({quote,requestId:prepared.id})}`);
      let updateWrites=0,loseUpdateResponse=Boolean(input.injectLostUpdateResponse);
      const subscriptionClient=new Proxy(stripe.subscriptions as any,{
        get(target,property){
          if(property==='update')return async(...args:any[])=>{updateWrites++;const accepted=await target.update(...args);if(loseUpdateResponse){loseUpdateResponse=false;throw new Error('QA injected lost subscription-update response after provider commit')}return accepted};
          const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;
        },
      });
      const upgradeClient=input.injectLostUpdateResponse?new Proxy(stripe as any,{
        get(target,property){if(property==='subscriptions')return subscriptionClient;const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;},
      }):stripe;
      const webhookFinalizationDeps={...upgradeDeps,client:upgradeClient,fulfill:undefined};
      const firstTransition=await confirmUpgrade(webhookFinalizationDeps,userId,String(prepared.id),quoteAmount);
      const transition=input.injectLostUpdateResponse?await confirmUpgrade(webhookFinalizationDeps,userId,String(prepared.id),quoteAmount):firstTransition;
      const [verifiedBeforeWebhook]=await pg`SELECT status,invoice_id FROM studio_plan_change_requests WHERE id=${String(prepared.id)}::uuid`;
      const [bindingBeforeWebhook]=await pg`SELECT version,plan_key,stripe_price_id FROM studio_plan_current_bindings WHERE subscription_id=${paidSub.id} AND user_id=${userId} ORDER BY version DESC LIMIT 1`;
      if(transition.status!=='verified_awaiting_fulfillment'||verifiedBeforeWebhook?.status!=='verified'||Number(bindingBeforeWebhook?.version)!==input.expectedVersion-1||bindingBeforeWebhook?.stripe_price_id!==snapshot.current.priceId||!verifiedBeforeWebhook?.invoice_id)throw new Error(`Stripe TEST ${input.kind} did not remain unfinalized until its signed event: ${JSON.stringify({transition,status:verifiedBeforeWebhook?.status,invoice:verifiedBeforeWebhook?.invoice_id,binding:bindingBeforeWebhook})}`);
      const invoiceId=String(verifiedBeforeWebhook.invoice_id);
      const invoice=await stripe.invoices.retrieve(invoiceId);
      const event=await waitForInvoicePaidEvent(stripe,invoiceId,paidSub.id);
      // Stripe Test Clocks move provider time beyond wall-clock time. Freeze the
      // local webhook handler at the same provider time so its renewal-boundary
      // guard compares the pinned proration quote to the clock's current period.
      const webhook=await withFrozenDate(upgradeNow*1000,()=>signedWebhook(event));
      const replay=await withFrozenDate(upgradeNow*1000,()=>signedWebhook(event));
      const current=await stripe.subscriptions.retrieve(paidSub.id,{expand:['items.data.price']});
      const [binding]=await pg`SELECT version,plan_key,billing_interval,stripe_price_id,amount_minor,monthly_credits,provider_invoice_id FROM studio_plan_current_bindings WHERE subscription_id=${paidSub.id} AND user_id=${userId} ORDER BY version DESC LIMIT 1`;
      const [original]=await pg`SELECT plan_key,billing_interval,stripe_price_id,amount_minor FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${paidSub.id}`;
      const [topups]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_change_topup' AND idempotency_key=${`sale-plan-change-topup:${paidSub.id}:${String(prepared.id)}`}`;
      const [packAfter]=await pg`SELECT coalesce(sum(balance),0)::int AS balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='pack'`;
      const targetLine=(invoice.lines?.data??[]).find((line:any)=>invoiceLinePrice(line)===input.targetPriceId);
      const sameInterval=input.expectedInterval===snapshot.current.interval;
      const period=current.items.data[0];
      const anchorOk=sameInterval?current.billing_cycle_anchor===snapshot.current.billingAnchor&&period.current_period_start===snapshot.current.periodStart&&period.current_period_end===snapshot.current.periodEnd:current.billing_cycle_anchor===period.current_period_start&&period.current_period_start>=quote.prorationAt&&period.current_period_start<=quote.prorationAt+3600;
      let topupOk=Number(topups?.n)===0;
      if(input.expectTopup){
        const [creditPeriod]=await pg`SELECT start_at,end_at FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${paidSub.id} ORDER BY start_at DESC LIMIT 1`;
        const periodStartMs=new Date(creditPeriod?.start_at).getTime(),periodEndMs=new Date(creditPeriod?.end_at).getTime(),prorationMs=Number(quote.prorationAt)*1000;
        const expectedTopup=Math.floor((input.expectedCredits-Number(snapshot.current.monthlyCredits))*Math.max(0,Math.min(1,(periodEndMs-prorationMs)/(periodEndMs-periodStartMs))));
        topupOk=Number(topups?.n)===1&&Number(topups?.amount)===expectedTopup&&expectedTopup>0;
      }
      const catalog=await getCurrentBillingCatalog({id:userId});
      const catalogPlan=catalog.plans?.find((plan:any)=>plan.key===input.expectedPlan);
      const [terminalRequest]=await pg`SELECT status,invoice_id FROM studio_plan_change_requests WHERE id=${String(prepared.id)}::uuid`;
      const lostResponseRecovered=!input.injectLostUpdateResponse||(firstTransition.status==='held'&&transition.status==='verified_awaiting_fulfillment'&&updateWrites===1);
      const evidence={finalizer:'signed invoice.paid webhook',request:prepared.id,firstTransition:firstTransition.status,providerUpdateWrites:updateWrites,lostResponseRecovered,priorStatus:verifiedBeforeWebhook?.status,transition:transition.status,requestStatus:terminalRequest?.status,invoice:invoice.id,invoiceStatus:invoice.status,billingReason:invoice.billing_reason,quote:quoteAmount,amountDue:invoice.amount_due,amountPaid:invoice.amount_paid,event:event.id,webhook:webhook.statusCode,replay:replay.json().duplicate,version:binding?.version,plan:binding?.plan_key,interval:binding?.billing_interval,price:binding?.stripe_price_id,amount:binding?.amount_minor,credits:binding?.monthly_credits,topups,anchor:current.billing_cycle_anchor,periodStart:period.current_period_start,periodEnd:period.current_period_end};
      ok(`U${input.expectedVersion-1} signed Stripe TEST invoice.paid finalizes ${input.kind} upgrade with exact binding and credits`,lostResponseRecovered&&transition.status==='verified_awaiting_fulfillment'&&verifiedBeforeWebhook?.status==='verified'&&terminalRequest?.status==='finalized'&&terminalRequest.invoice_id===invoice.id&&invoice.livemode===false&&invoice.status==='paid'&&invoice.billing_reason==='subscription_update'&&invoice.currency==='usd'&&invoice.amount_due===quoteAmount&&invoice.amount_paid===quoteAmount&&!!targetLine&&current.livemode===false&&current.status==='active'&&!current.schedule&&id(current.items.data[0].price)===input.targetPriceId&&anchorOk&&binding?.provider_invoice_id===invoice.id&&Number(binding?.version)===input.expectedVersion&&binding?.plan_key===input.expectedPlan&&binding?.billing_interval===input.expectedInterval&&binding?.stripe_price_id===input.targetPriceId&&Number(binding?.amount_minor)===input.expectedAmount&&Number(binding?.monthly_credits)===input.expectedCredits&&original?.plan_key==='plan_pro'&&original?.billing_interval==='year'&&original?.stripe_price_id===proYearPriceId&&Number(original?.amount_minor)===94800&&webhook.statusCode===200&&replay.statusCode===200&&replay.json().duplicate===true&&topupOk&&Number(packAfter?.balance)===Number(packBeforeUpgrades?.balance)&&catalogPlan?.available===true&&catalogPlan?.creditsPerMonth===input.expectedCredits,JSON.stringify(evidence));
      console.log(`TEST UPGRADE evidence request=${prepared.id} kind=${input.kind} subscription=${paidSub.id} invoice=${invoice.id} event=${event.id} quote_due=${quoteAmount} paid=${invoice.amount_paid} target_price=${input.targetPriceId} version=${binding?.version} topup_count=${topups?.n} topup_amount=${topups?.amount}`);
    };
    await runProviderUpgrade({requestKey:`qa-clock-${qaRunId}-upgrade-mid-to-pro-month`,targetPlan:'plan_pro',targetInterval:'month',targetPriceId:proMonthPriceId,expectedVersion:2,expectedPlan:'plan_pro',expectedInterval:'month',expectedAmount:9900,expectedCredits:2400,kind:'cross-tier',expectTopup:true,injectLostUpdateResponse:true});
    await runProviderUpgrade({requestKey:`qa-clock-${qaRunId}-upgrade-pro-month-to-year`,targetPlan:'plan_pro',targetInterval:'year',targetPriceId:proYearPriceId,expectedVersion:3,expectedPlan:'plan_pro',expectedInterval:'year',expectedAmount:94800,expectedCredits:2400,kind:'same-plan interval',expectTopup:false});
    const {runStripeRecoveryReadinessTest}=await import('./stripe-recovery-readiness-test.js');
    await runStripeRecoveryReadinessTest({stripe,db,pg,qaRunId,midSaleId,signedWebhook,resolvePlanSaleReviewHold,ok});
  }finally{
    if(clockId){
      try{
        let clock=await stripe.testHelpers.testClocks.retrieve(clockId);
        if(clock.livemode!==false)throw new Error('Refusing to clean a non-TEST clock');
        if(clock.status==='advancing')clock=await waitForClock(stripe,clockId);
        if(clock.status==='ready')await stripe.testHelpers.testClocks.del(clockId);
      }catch(error){console.warn(`Stripe TEST clock cleanup needs review for ${clockId}: ${String(error)}`)}
    }
  }
}
