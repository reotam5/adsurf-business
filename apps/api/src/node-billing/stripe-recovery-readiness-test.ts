import type Stripe from 'stripe';
import {sql} from 'drizzle-orm';
import {appPlanChangeDeps} from './plan-change-app.js';
import {prepareUpgradeQuote,confirmUpgrade} from './plan-change-service.js';
import {grantPlanSaleMonth} from './plan-sale-credits.js';
import {applyEntry} from './ledger.js';
import {dueCreditMonth} from './plan-sale-terms.js';

type Input={
  stripe:Stripe;
  db:any;
  pg:any;
  qaRunId:string;
  midSaleId:string;
  signedWebhook:(event:any)=>Promise<any>;
  resolvePlanSaleReviewHold:(holdId:string,note:string)=>Promise<any>;
  ok:(name:string,condition:boolean,extra?:string)=>void;
};

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const id=(value:any)=>typeof value==='string'?value:value?.id??null;
const invoiceSubscription=(invoice:any)=>id(invoice?.parent?.subscription_details?.subscription??invoice?.subscription);

async function readyClock(stripe:Stripe,clockId:string):Promise<any>{
  for(let i=0;i<120;i++){
    const clock=await stripe.testHelpers.testClocks.retrieve(clockId);
    if(clock.livemode!==false)throw new Error('Refusing a non-TEST recovery clock');
    if(clock.status==='ready')return clock;
    if(clock.status==='internal_failure')throw new Error(`Stripe TEST recovery clock failed: ${(clock.status_details as any)?.internal_failure?.failure_message??'unknown failure'}`);
    await sleep(1000);
  }
  throw new Error(`Stripe TEST recovery clock ${clockId} did not become ready`);
}

async function frozen<T>(atMs:number,run:()=>Promise<T>):Promise<T>{
  const original=globalThis.Date;
  const replacement=new Proxy(original,{
    construct(target,args,newTarget){return Reflect.construct(target,args.length?args:[atMs],newTarget)},
    get(target,property){return property==='now'?()=>atMs:Reflect.get(target,property,target)},
  });
  globalThis.Date=replacement as DateConstructor;
  try{return await run()}finally{globalThis.Date=original;}
}

async function waitInvoiceEvent(stripe:Stripe,type:'invoice.paid'|'invoice.payment_failed',invoiceId:string,subscriptionId:string):Promise<any>{
  const floor=Math.floor(Date.now()/1000)-3600;
  for(let attempt=0;attempt<40;attempt++){
    const events=await stripe.events.list({type,created:{gte:floor},limit:100});
    const found=events.data.find((event:any)=>event.livemode===false&&event.data?.object?.id===invoiceId&&invoiceSubscription(event.data.object)===subscriptionId);
    if(found)return found;
    await sleep(1500);
  }
  throw new Error(`Stripe TEST ${type} event did not appear for ${invoiceId} / ${subscriptionId}`);
}

async function waitFailedInvoiceEvent(stripe:Stripe,subscriptionId:string):Promise<any>{
  const floor=Math.floor(Date.now()/1000)-3600;
  for(let attempt=0;attempt<40;attempt++){
    const events=await stripe.events.list({type:'invoice.payment_failed',created:{gte:floor},limit:100});
    const found=events.data.find((event:any)=>event.livemode===false&&invoiceSubscription(event.data?.object)===subscriptionId&&event.data?.object?.billing_reason==='subscription_cycle');
    if(found)return found;
    await sleep(1500);
  }
  throw new Error(`Stripe TEST did not emit invoice.payment_failed for ${subscriptionId}`);
}

async function waitChargeRelatedEvent(stripe:Stripe,type:string,chargeId:string):Promise<any>{
  const floor=Math.floor(Date.now()/1000)-3600;
  for(let attempt=0;attempt<40;attempt++){
    const events=await stripe.events.list({type:type as any,created:{gte:floor},limit:100});
    const found=events.data.find((event:any)=>{
      if(event.livemode!==false||event.type!==type)return false;
      const object=event.data?.object;
      return type==='charge.refunded'?object?.id===chargeId:id(object?.charge)===chargeId;
    });
    if(found)return found;
    await sleep(1500);
  }
  throw new Error(`Stripe TEST ${type} event did not appear for charge ${chargeId}`);
}

async function waitDisputeEvent(stripe:Stripe,type:string,disputeId:string):Promise<any>{
  const floor=Math.floor(Date.now()/1000)-3600;
  for(let attempt=0;attempt<40;attempt++){
    const events=await stripe.events.list({type:type as any,created:{gte:floor},limit:100});
    const found=events.data.find((event:any)=>event.livemode===false&&event.type===type&&event.data?.object?.id===disputeId);
    if(found)return found;
    await sleep(1500);
  }
  throw new Error(`Stripe TEST ${type} event did not appear for dispute ${disputeId}`);
}

export async function runStripeRecoveryReadinessTest(input:Input):Promise<void>{
  const {stripe,db,pg,qaRunId,midSaleId,signedWebhook,resolvePlanSaleReviewHold,ok}=input;
  let clockId:string|null=null;
  let recoverySaleId:string|null=null;
  let recoveryPublicationStarted=false;
  const recoveryPriceIds:string[]=[];
  const cleanupSubscriptions:string[]=[];
  try{
    const clock=await stripe.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000)-120,name:`AdSurf BIL payment recovery ${qaRunId}`});
    if(clock.livemode!==false)throw new Error('Refusing a non-TEST payment recovery clock');
    clockId=clock.id;
    await readyClock(stripe,clock.id);
    const [sale]=await pg`SELECT monthly_stripe_price_id,annual_stripe_price_id FROM studio_plan_sales WHERE id=${midSaleId}::uuid AND status='published' AND plan_key='plan_mid'`;
    const midMonthPriceId=String(sale?.monthly_stripe_price_id??'');
    const midYearPriceId=String(sale?.annual_stripe_price_id??'');
    if(!midMonthPriceId||!midYearPriceId)throw new Error('Published Mid TEST monthly and annual prices are required for recovery test');
    const midMonthPrice=await stripe.prices.retrieve(midMonthPriceId);
    if(midMonthPrice.livemode!==false||midMonthPrice.currency!=='usd'||midMonthPrice.unit_amount!==4900||midMonthPrice.recurring?.interval!=='month')throw new Error('TEST recovery fixture monthly price did not match the published Mid offer');
    const midYearPrice=await stripe.prices.retrieve(midYearPriceId);
    if(midYearPrice.livemode!==false||midYearPrice.currency!=='usd'||midYearPrice.unit_amount!==46800||midYearPrice.recurring?.interval!=='year')throw new Error('TEST review fixture annual price did not match the published Mid offer');

    const userId=`qa_recovery_${qaRunId}`;
    const email=`adsurf.qa.recovery.${qaRunId}@example.com`;
    const customer=await stripe.customers.create({email,name:'AdSurf TEST Recovery Buyer',test_clock:clock.id,metadata:{userId}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:recovery-customer`});
    const paymentMethod=await stripe.paymentMethods.create({type:'card',card:{token:'tok_visa'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:recovery-payment-method`});
    if(customer.livemode!==false||id(customer.test_clock)!==clock.id||paymentMethod.livemode!==false)throw new Error('TEST recovery customer/payment method escaped the isolated clock');
    await stripe.paymentMethods.attach(paymentMethod.id,{customer:customer.id});
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:paymentMethod.id}});
    await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${userId},'TEST Recovery Buyer',${email},true)`;
    const created=await stripe.subscriptions.create({customer:customer.id,items:[{price:midMonthPriceId}],default_payment_method:paymentMethod.id,payment_behavior:'error_if_incomplete',collection_method:'charge_automatically',automatic_tax:{enabled:false},metadata:{userId,itemKey:'plan_mid'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:recovery-subscription`});
    cleanupSubscriptions.push(created.id);
    const initialSub=await stripe.subscriptions.retrieve(created.id,{expand:['latest_invoice','items.data.price']});
    const initialInvoice=typeof initialSub.latest_invoice==='string'?await stripe.invoices.retrieve(initialSub.latest_invoice,{expand:['lines.data.price']}):initialSub.latest_invoice;
    const initialItem=initialSub.items.data[0],periodStart=Number(initialItem.current_period_start),monthlyEnd=Number(initialItem.current_period_end);
    if(initialSub.livemode!==false||initialSub.status!=='active'||initialSub.metadata?.userId!==userId||id(initialSub.customer)!==customer.id||initialItem.price.id!==midMonthPriceId||initialInvoice?.status!=='paid'||initialInvoice?.amount_paid!==4900||initialInvoice?.currency!=='usd')throw new Error(`TEST recovery subscriber did not start with the published paid Mid month: ${initialSub.id}`);
    await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,plan_key,stripe_subscription_id,plan_current_period_end) VALUES(${userId},${customer.id},'plan_mid',${initialSub.id},${new Date(monthlyEnd*1000).toISOString()}::timestamp)`;
    await pg`INSERT INTO studio_billing_checkout_intents(session_id,user_id,item_key,kind,status,stripe_customer_id,stripe_price_id,stripe_subscription_id) VALUES(${`cs_test_qa_recovery_${qaRunId}`},${userId},'plan_mid','plan','completed',${customer.id},${midMonthPriceId},${initialSub.id})`;
    const initialEvent=await waitInvoiceEvent(stripe,'invoice.paid',String(initialInvoice?.id),initialSub.id);
    const initialWebhook=await frozen(periodStart*1000,()=>signedWebhook(initialEvent));
    const [initialGrant]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
    if(initialWebhook.statusCode!==200||Number(initialGrant?.n)!==1||Number(initialGrant?.amount)!==1100)throw new Error('TEST recovery fixture did not establish exactly one initial Mid credit grant');

    // Seed a negative plan balance in the disposable DB only. The signed TEST
    // upgrade event must record the zero-rounded decision without forgiving debt.
    await db.transaction(async(tx:any)=>{
      await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR NO KEY UPDATE`);
      await applyEntry(tx,{userId,lot:'plan',amount:-1600,entryType:'qa_negative_plan_balance',idempotencyKey:`qa-clock:${qaRunId}:negative-plan-balance`,refType:'qa',refId:initialSub.id});
    });
    const topupAt=monthlyEnd-600;
    let currentClock=await readyClock(stripe,clock.id);
    while(currentClock.frozen_time<topupAt){
      const step=Math.min(topupAt,currentClock.frozen_time+28*24*60*60);
      await stripe.testHelpers.testClocks.advance(clock.id,{frozen_time:step});
      currentClock=await readyClock(stripe,clock.id);
      if(currentClock.frozen_time!==step)throw new Error(`TEST recovery clock stopped at ${currentClock.frozen_time}, expected ${step}`);
    }
    if(currentClock.frozen_time!==topupAt)throw new Error('TEST recovery clock did not reach ten minutes before monthly paid-through');
    // Ten minutes before renewal, the advertised $99 Pro offer can produce a proration
    // below Stripe's minimum automatic card charge. Use an isolated, temporary TEST-only
    // Pro sale sized for a collectible proration in this edge case. The normal advertised
    // prices are verified in the checkout/upgrade runs.
    const {savePlanSaleDraft,publishPlanSale}=await import('./plan-sales.js');
    const recoveryDraft=await savePlanSaleDraft('plan_pro',{currency:'usd',monthlyPriceCents:250000,annualMonthlyPriceCents:7900,monthlyCompareCents:null,annualMonthlyCompareCents:null,monthlyCredits:2400,annualMonthlyCredits:2400});
    recoverySaleId=String(recoveryDraft.id);
    recoveryPublicationStarted=true;
    const recoveryPublication=await publishPlanSale(stripe,'plan_pro',recoverySaleId);
    for(const priceId of [(recoveryPublication.sale as any).monthly_stripe_price_id,(recoveryPublication.sale as any).annual_stripe_price_id])if(priceId)recoveryPriceIds.push(String(priceId));
    const recoveryProMonthPriceId=String((recoveryPublication.sale as any).monthly_stripe_price_id??'');
    const recoveryPrice=await stripe.prices.retrieve(recoveryProMonthPriceId);
    if(!recoveryProMonthPriceId||recoveryPrice.livemode!==false||recoveryPrice.currency!=='usd'||recoveryPrice.unit_amount!==250000||recoveryPrice.recurring?.interval!=='month')throw new Error('Temporary Pro recovery price is not the exact isolated TEST fixture');
    const upgradeDeps=appPlanChangeDeps(stripe,{now:()=>topupAt,expectedLivemode:async()=>false,fulfillmentReady:()=>true});
    const request=await prepareUpgradeQuote(upgradeDeps,userId,`qa-clock-${qaRunId}-zero-topup-upgrade`,'plan_pro','month');
    const quote=request.provider_quote as any;
    if(request.kind!=='upgrade'||quote?.subscriptionId!==initialSub.id||quote?.targetPriceId!==recoveryProMonthPriceId||quote?.prorationAt!==topupAt||!Number.isSafeInteger(quote?.amountDueMinor))throw new Error(`TEST near-boundary upgrade quote did not pin the exact target: ${JSON.stringify({request:request.id,quote})}`);
    const confirmed=await confirmUpgrade({...upgradeDeps,fulfill:undefined},userId,String(request.id),Number(quote.amountDueMinor));
    const [requestBeforeEvent]=await pg`SELECT status,invoice_id,hold_reason,provider_sent_at FROM studio_plan_change_requests WHERE id=${String(request.id)}::uuid`;
    if(confirmed.status!=='verified_awaiting_fulfillment'||requestBeforeEvent?.status!=='verified'||!requestBeforeEvent?.invoice_id){
      const afterSub=await stripe.subscriptions.retrieve(initialSub.id,{expand:['latest_invoice','items.data.price']});
      const latest=typeof afterSub.latest_invoice==='string'?await stripe.invoices.retrieve(afterSub.latest_invoice):afterSub.latest_invoice;
      throw new Error(`TEST near-boundary upgrade did not wait for its signed event: ${JSON.stringify({confirmed,requestBeforeEvent,subscriptionStatus:afterSub.status,priceId:afterSub.items.data[0]?.price?.id,latestInvoice:latest&&{id:latest.id,status:latest.status,billingReason:latest.billing_reason,amountDue:latest.amount_due,amountPaid:latest.amount_paid,currency:latest.currency},pendingUpdate:afterSub.pending_update})}`);
    }
    const upgradeInvoice=await stripe.invoices.retrieve(String(requestBeforeEvent.invoice_id),{expand:['lines.data.price']});
    const upgradeEvent=await waitInvoiceEvent(stripe,'invoice.paid',String(upgradeInvoice?.id),initialSub.id);
    const upgradeWebhook=await frozen(topupAt*1000,()=>signedWebhook(upgradeEvent));
    const upgradeReplay=await frozen(topupAt*1000,()=>signedWebhook(upgradeEvent));
    const [topup]=await pg`SELECT amount,metadata FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_change_topup' AND idempotency_key=${`sale-plan-change-topup:${initialSub.id}:${String(request.id)}`}`;
    const [planAfterTopup]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    const [currentBinding]=await pg`SELECT version,plan_key,billing_interval,stripe_price_id FROM studio_plan_current_bindings WHERE subscription_id=${initialSub.id} AND user_id=${userId} ORDER BY version DESC LIMIT 1`;
    const creditMonth=dueCreditMonth(new Date(periodStart*1000),new Date(monthlyEnd*1000),new Date(topupAt*1000));
    if(!creditMonth)throw new Error('TEST upgrade time was outside its paid monthly credit period');
    const expectedTopup=Math.floor(1300*Math.max(0,Math.min(1,(creditMonth.end.getTime()-topupAt*1000)/(creditMonth.end.getTime()-creditMonth.start.getTime()))));
    const afterUpgrade=await stripe.subscriptions.retrieve(initialSub.id,{expand:['items.data.price']});
    const zeroTopupOk=expectedTopup===0&&upgradeEvent.livemode===false&&upgradeInvoice.livemode===false&&upgradeInvoice.status==='paid'&&upgradeInvoice.billing_reason==='subscription_update'&&upgradeInvoice.currency==='usd'&&upgradeInvoice.amount_due===Number(quote.amountDueMinor)&&upgradeInvoice.amount_paid===Number(quote.amountDueMinor)&&upgradeWebhook.statusCode===200&&upgradeReplay.statusCode===200&&upgradeReplay.json().duplicate===true&&Number(topup?.amount)===0&&Number(topup?.metadata?.previousMonthlyCredits)===1100&&Number(topup?.metadata?.newMonthlyCredits)===2400&&new Date(topup?.metadata?.at).getTime()===topupAt*1000&&Number(planAfterTopup?.balance)===-500&&currentBinding?.plan_key==='plan_pro'&&currentBinding?.billing_interval==='month'&&currentBinding?.stripe_price_id===recoveryProMonthPriceId&&id(afterUpgrade.items.data[0].price)===recoveryProMonthPriceId;
    ok('C8 real signed Stripe TEST monthly tier upgrade near paid-through records one zero top-up and preserves negative plan debt',zeroTopupOk,JSON.stringify({clock:clock.id,subscription:initialSub.id,request:request.id,invoice:upgradeInvoice.id,event:upgradeEvent.id,prorationAt:topupAt,secondsToCreditBoundary:creditMonth.end.getTime()/1000-topupAt,temporaryTestPrice:recoveryProMonthPriceId,quotedAmount:quote.amountDueMinor,expectedTopup,topup:topup?.amount,balance:planAfterTopup?.balance,binding:currentBinding,webhook:upgradeWebhook.statusCode,replay:upgradeReplay.json().duplicate}));
    console.log(`TEST ZERO TOPUP evidence subscription=${initialSub.id} request=${request.id} invoice=${upgradeInvoice.id} event=${upgradeEvent.id} proration_at=${topupAt} seconds_to_period_end=${creditMonth.end.getTime()/1000-topupAt} temporary_test_price=${recoveryProMonthPriceId} topup=0 balance=${planAfterTopup?.balance}`);

    // Remove both payment-method fallbacks so the next Pro monthly renewal genuinely
    // fails in Stripe TEST. Updating to a new TEST card and paying the same invoice must
    // restore the paid period and issue exactly one current-plan credit grant.
    await stripe.subscriptions.update(initialSub.id,{default_payment_method:''});
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:''}});
    const proBeforeFailure=await stripe.subscriptions.retrieve(initialSub.id,{expand:['items.data.price']});
    const failedBoundary=Number(proBeforeFailure.items.data[0].current_period_end);
    const failClock=await stripe.testHelpers.testClocks.advance(clock.id,{frozen_time:failedBoundary+3600+1});
    if(failClock.status==='internal_failure')throw new Error(`Stripe TEST recovery clock failed at renewal: ${(failClock.status_details as any)?.internal_failure?.failure_message??'unknown failure'}`);
    currentClock=await readyClock(stripe,clock.id);
    if(currentClock.frozen_time!==failedBoundary+3600+1)throw new Error('Stripe TEST recovery clock did not reach the failed renewal window');
    const failureEvent=await waitFailedInvoiceEvent(stripe,initialSub.id);
    const failedInvoice=await stripe.invoices.retrieve(String(failureEvent.data.object.id),{expand:['payment_intent']});
    const pastDueSub=await stripe.subscriptions.retrieve(initialSub.id);
    const failureWebhook=await frozen((failedBoundary+3600+1)*1000,()=>signedWebhook(failureEvent));
    const noPaidGrant=await grantPlanSaleMonth(userId,initialSub.id,new Date((failedBoundary+1)*1000));
    const [bindingAfterFailure]=await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${initialSub.id} AND user_id=${userId}`;
    const [periodsAfterFailure]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${initialSub.id}`;
    const [grantsAfterFailure]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
    const [planAfterFailure]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    const {getPlanState}=await import('./helpers.js');
    const {subscriptionAllowsAppUse}=await import('../node-studio/subscription-access.js');
    const failedAppUse=await frozen((failedBoundary+1)*1000,async()=>subscriptionAllowsAppUse(await getPlanState(userId)));
    const failureOk=failureEvent.livemode===false&&failedInvoice.livemode===false&&failedInvoice.status==='open'&&failedInvoice.amount_paid===0&&failedInvoice.billing_reason==='subscription_cycle'&&pastDueSub.status==='past_due'&&failureWebhook.statusCode===200&&noPaidGrant.applied===false&&['outside_paid_period','inactive_or_unbound'].includes(String(noPaidGrant.reason))&&!failedAppUse&&Number(periodsAfterFailure?.n)===1&&Number(grantsAfterFailure?.n)===1&&Number(grantsAfterFailure?.amount)===1100&&new Date(bindingAfterFailure?.paid_through).getTime()===failedBoundary*1000&&Number(planAfterFailure?.balance)===-500;
    ok('C9 real Stripe TEST renewal failure leaves paid-through, generation access, and credit ledgers unchanged',failureOk,JSON.stringify({subscription:initialSub.id,invoice:failedInvoice.id,event:failureEvent.id,subscriptionStatus:pastDueSub.status,webhook:failureWebhook.statusCode,grant:noPaidGrant,periods:periodsAfterFailure?.n,grants:grantsAfterFailure?.n,paidThrough:bindingAfterFailure?.paid_through,planBalance:planAfterFailure?.balance,appUse:failedAppUse}));
    console.log(`TEST FAILURE evidence subscription=${initialSub.id} invoice=${failedInvoice.id} event=${failureEvent.id} status=${failedInvoice.status} plan_access=${failedAppUse} grants=${grantsAfterFailure?.n}`);

    const replacementMethod=await stripe.paymentMethods.create({type:'card',card:{token:'tok_visa'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:replacement-payment-method`});
    await stripe.paymentMethods.attach(replacementMethod.id,{customer:customer.id});
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:replacementMethod.id}});
    await stripe.subscriptions.update(initialSub.id,{default_payment_method:replacementMethod.id});
    const recoveredInvoice=await stripe.invoices.pay(String(failedInvoice?.id),{payment_method:replacementMethod.id});
    if(recoveredInvoice.id!==failedInvoice.id||recoveredInvoice.status!=='paid'||recoveredInvoice.livemode!==false||recoveredInvoice.amount_paid!==250000)throw new Error(`Stripe TEST renewal did not recover on the same invoice: ${recoveredInvoice.id}`);
    const paidEvent=await waitInvoiceEvent(stripe,'invoice.paid',String(recoveredInvoice?.id),initialSub.id);
    const paidWebhook=await frozen((failedBoundary+3600+1)*1000,()=>signedWebhook(paidEvent));
    const paidReplay=await frozen((failedBoundary+3600+1)*1000,()=>signedWebhook(paidEvent));
    // Re-deliver the original signed TEST failure after the same invoice has been paid.
    // It must remain a duplicate and cannot reverse the recovered binding or grant.
    const delayedFailureReplay=await frozen((failedBoundary+3600+1)*1000,()=>signedWebhook(failureEvent));
    const recoveredSub=await stripe.subscriptions.retrieve(initialSub.id);
    const [bindingAfterRecovery]=await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${initialSub.id} AND user_id=${userId}`;
    const [periodsAfterRecovery]=await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${initialSub.id}`;
    const [grantsAfterRecovery]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
    const [planAfterRecovery]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${userId} AND lot='plan'`;
    const paidAppUse=await frozen((failedBoundary+3600+1)*1000,async()=>subscriptionAllowsAppUse(await getPlanState(userId)));
    const recoveryOk=paidEvent.livemode===false&&paidEvent.data.object.id===failedInvoice.id&&recoveredInvoice.billing_reason==='subscription_cycle'&&recoveredSub.status==='active'&&paidWebhook.statusCode===200&&paidReplay.statusCode===200&&paidReplay.json().duplicate===true&&delayedFailureReplay.statusCode===200&&delayedFailureReplay.json().duplicate===true&&Number(periodsAfterRecovery?.n)===2&&Number(grantsAfterRecovery?.n)===2&&Number(grantsAfterRecovery?.amount)===3500&&new Date(bindingAfterRecovery?.paid_through).getTime()===Number(recoveredInvoice.lines.data[0].period.end)*1000&&Number(planAfterRecovery?.balance)===1900&&paidAppUse;
    ok('C10 a new TEST card recovers the same failed renewal and grants one exact Pro credit period',recoveryOk,JSON.stringify({subscription:initialSub.id,failedInvoice:failedInvoice.id,recoveredInvoice:recoveredInvoice.id,event:paidEvent.id,subscriptionStatus:recoveredSub.status,webhook:paidWebhook.statusCode,replay:paidReplay.json().duplicate,periods:periodsAfterRecovery?.n,grants:grantsAfterRecovery?.n,grantAmount:grantsAfterRecovery?.amount,paidThrough:bindingAfterRecovery?.paid_through,planBalance:planAfterRecovery?.balance,appUse:paidAppUse}));
    ok('C10a delayed duplicate Stripe TEST failure after recovery cannot revoke access or alter grants',delayedFailureReplay.statusCode===200&&delayedFailureReplay.json().duplicate===true&&recoveredSub.status==='active'&&paidAppUse&&Number(periodsAfterRecovery?.n)===2&&Number(grantsAfterRecovery?.n)===2&&Number(grantsAfterRecovery?.amount)===3500&&Number(planAfterRecovery?.balance)===1900&&new Date(bindingAfterRecovery?.paid_through).getTime()===Number(recoveredInvoice.lines.data[0].period.end)*1000,JSON.stringify({event:failureEvent.id,duplicate:delayedFailureReplay.json().duplicate,subscriptionStatus:recoveredSub.status,periods:periodsAfterRecovery?.n,grants:grantsAfterRecovery?.n,grantAmount:grantsAfterRecovery?.amount,paidThrough:bindingAfterRecovery?.paid_through,balance:planAfterRecovery?.balance,appUse:paidAppUse}));
    console.log(`TEST RECOVERY evidence subscription=${initialSub.id} failed_invoice=${failedInvoice.id} event=${paidEvent.id} credits=${grantsAfterRecovery?.amount} balance=${planAfterRecovery?.balance}`);

    const createReviewSubscription=async(kind:'refund'|'dispute',token:'tok_visa'|'tok_createDispute',interval:'month'|'year'='month')=>{
      const reviewUserId=`qa_review_${kind}_${qaRunId}`;
      const reviewEmail=`adsurf.qa.review.${kind}.${qaRunId}@example.com`;
      const reviewCustomer=await stripe.customers.create({email:reviewEmail,name:`AdSurf TEST ${kind} Review Buyer`,test_clock:clock.id,metadata:{userId:reviewUserId}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:${kind}-review-customer`});
      const reviewMethod=await stripe.paymentMethods.create({type:'card',card:{token}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:${kind}-review-payment-method`});
      if(reviewCustomer.livemode!==false||id(reviewCustomer.test_clock)!==clock.id||reviewMethod.livemode!==false)throw new Error(`TEST ${kind} review customer/payment method escaped the isolated clock`);
      await stripe.paymentMethods.attach(reviewMethod.id,{customer:reviewCustomer.id});
      await stripe.customers.update(reviewCustomer.id,{invoice_settings:{default_payment_method:reviewMethod.id}});
      await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${reviewUserId},${`TEST ${kind} Review Buyer`},${reviewEmail},true)`;
      const expectedPriceId=interval==='year'?midYearPriceId:midMonthPriceId;
      const expectedAmount=interval==='year'?46800:4900;
      const reviewSubCreated=await stripe.subscriptions.create({customer:reviewCustomer.id,items:[{price:expectedPriceId}],default_payment_method:reviewMethod.id,payment_behavior:'error_if_incomplete',collection_method:'charge_automatically',automatic_tax:{enabled:false},metadata:{userId:reviewUserId,itemKey:'plan_mid'}},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:${kind}-review-subscription`});
      cleanupSubscriptions.push(reviewSubCreated.id);
      const reviewSub=await stripe.subscriptions.retrieve(reviewSubCreated.id,{expand:['latest_invoice','items.data.price']});
      const reviewInvoiceId=id(reviewSub.latest_invoice);
      if(!reviewInvoiceId)throw new Error(`Stripe TEST ${kind} review subscription has no latest invoice`);
      const reviewInvoice:any=await stripe.invoices.retrieve(reviewInvoiceId,{expand:['lines.data.price','payments.data.payment.payment_intent']});
      const reviewItem=reviewSub.items.data[0],reviewStart=Number(reviewItem.current_period_start),reviewEnd=Number(reviewItem.current_period_end);
      if(reviewSub.livemode!==false||reviewSub.status!=='active'||reviewSub.metadata?.userId!==reviewUserId||id(reviewSub.customer)!==reviewCustomer.id||reviewItem.price.id!==expectedPriceId||reviewItem.price.recurring?.interval!==interval||reviewInvoice?.status!=='paid'||reviewInvoice?.amount_paid!==expectedAmount||reviewInvoice?.currency!=='usd')throw new Error(`Stripe TEST ${kind} review subscription did not start with the published paid Mid ${interval}: ${reviewSub.id}`);
      await pg`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id,plan_key,stripe_subscription_id,plan_current_period_end) VALUES(${reviewUserId},${reviewCustomer.id},'plan_mid',${reviewSub.id},${new Date(reviewEnd*1000).toISOString()}::timestamp)`;
      await pg`INSERT INTO studio_billing_checkout_intents(session_id,user_id,item_key,kind,status,stripe_customer_id,stripe_price_id,stripe_subscription_id) VALUES(${`cs_test_qa_${kind}_${qaRunId}`},${reviewUserId},'plan_mid','plan','completed',${reviewCustomer.id},${expectedPriceId},${reviewSub.id})`;
      const reviewInitialEvent=await waitInvoiceEvent(stripe,'invoice.paid',String(reviewInvoice.id),reviewSub.id);
      const reviewInitialWebhook=await frozen(reviewStart*1000,()=>signedWebhook(reviewInitialEvent));
      const [reviewGrant]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${reviewUserId} AND entry_type='grant_plan_monthly'`;
      if(reviewInitialWebhook.statusCode!==200||Number(reviewGrant?.n)!==1||Number(reviewGrant?.amount)!==1100)throw new Error(`Stripe TEST ${kind} review fixture did not establish exactly one initial Mid grant`);
      const invoicePayments=await stripe.invoicePayments.list({invoice:reviewInvoice.id,limit:10,expand:['data.payment.payment_intent']});
      const invoicePayment:any=invoicePayments.data.find((row:any)=>row.status==='paid'&&row.payment?.type==='payment_intent');
      const paymentIntentId=id(invoicePayment?.payment?.payment_intent)??id(reviewInvoice.payment_intent);
      if(invoicePayment?.livemode!==false||id(invoicePayment?.invoice)!==reviewInvoice.id||!paymentIntentId)throw new Error(`Stripe TEST ${kind} review subscription invoice has no paid InvoicePayment->PaymentIntent binding: ${JSON.stringify({invoice:reviewInvoice.id,invoicePayment:invoicePayment&&{id:invoicePayment.id,status:invoicePayment.status,livemode:invoicePayment.livemode,invoice:id(invoicePayment.invoice),paymentIntent:id(invoicePayment.payment?.payment_intent)}})}`);
      const paymentIntent=await stripe.paymentIntents.retrieve(paymentIntentId);
      const charge:any=typeof paymentIntent.latest_charge==='string'?await stripe.charges.retrieve(paymentIntent.latest_charge):paymentIntent.latest_charge;
      if(!charge?.id||charge.livemode!==false||id(charge.payment_intent)!==paymentIntent.id||charge.amount!==expectedAmount||charge.currency!=='usd')throw new Error(`Stripe TEST ${kind} review Charge did not match its paid invoice`);
      return {userId:reviewUserId,customer:reviewCustomer,sub:reviewSub,invoice:reviewInvoice,invoicePayment,start:reviewStart,end:reviewEnd,paymentIntent,charge,reviewGrant,interval};
    };

    const refundFixture=await createReviewSubscription('refund','tok_visa');
    const [refundBalanceBefore]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${refundFixture.userId} AND lot='plan'`;
    const refundAccessBefore=await frozen(refundFixture.start*1000,async()=>subscriptionAllowsAppUse(await getPlanState(refundFixture.userId)));
    const providerRefund:any=await stripe.refunds.create({payment_intent:refundFixture.paymentIntent.id,amount:1000},{idempotencyKey:`adsurf-bil-qa:${qaRunId}:subscription-partial-refund`});
    const refundCreatedEvent=await waitChargeRelatedEvent(stripe,'refund.created',refundFixture.charge.id);
    const refundCreatedWebhook=await signedWebhook(refundCreatedEvent);
    const [refundCreatedHold]=await pg`SELECT kind,event_type,status,amount_minor,currency,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${refundFixture.charge.id}`;
    const refundEvent=await waitChargeRelatedEvent(stripe,'charge.refunded',refundFixture.charge.id);
    const refundWebhook=await signedWebhook(refundEvent);
    const refundReplay=await signedWebhook(refundEvent);
    const [refundHold]=await pg`SELECT kind,event_type,status,amount_minor,currency,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${refundFixture.charge.id}`;
    const [refundBalanceAfter]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${refundFixture.userId} AND lot='plan'`;
    const refundAccessAfter=await frozen(refundFixture.start*1000,async()=>subscriptionAllowsAppUse(await getPlanState(refundFixture.userId)));
    const refundCreatedPolicyOk=refundCreatedEvent.livemode===false&&refundCreatedEvent.data.object.id===providerRefund.id&&refundCreatedWebhook.statusCode===200&&refundCreatedHold?.kind==='refunded'&&refundCreatedHold?.event_type==='refund.created'&&refundCreatedHold?.status==='open'&&Number(refundCreatedHold?.amount_minor)===1000&&refundCreatedHold?.currency==='USD'&&refundCreatedHold?.latest_event_id===refundCreatedEvent.id;
    const refundPolicyOk=refundCreatedPolicyOk&&providerRefund.status==='succeeded'&&providerRefund.amount===1000&&providerRefund.currency==='usd'&&id(providerRefund.payment_intent)===refundFixture.paymentIntent.id&&refundFixture.paymentIntent.livemode===false&&refundFixture.charge.livemode===false&&refundEvent.livemode===false&&refundEvent.data.object.id===refundFixture.charge.id&&refundWebhook.statusCode===200&&refundReplay.statusCode===200&&refundReplay.json().duplicate===true&&refundHold?.kind==='refunded'&&refundHold?.event_type==='charge.refunded'&&refundHold?.status==='open'&&Number(refundHold?.amount_minor)===1000&&refundHold?.currency==='USD'&&refundHold?.latest_event_id===refundEvent.id&&Number(refundBalanceBefore?.balance)===1100&&Number(refundBalanceAfter?.balance)===1100&&refundAccessBefore&&refundAccessAfter;
    ok('C11 Stripe TEST refund.created and charge.refunded open the same manual hold; access and existing credits stay unchanged',refundPolicyOk,JSON.stringify({subscription:refundFixture.sub.id,invoice:refundFixture.invoice.id,charge:refundFixture.charge.id,refund:providerRefund.id,refundCreatedEvent:refundCreatedEvent.id,refundCreatedHold,refundEvent:refundEvent.id,refundStatus:providerRefund.status,refundAmount:providerRefund.amount,hold:refundHold,balanceBefore:refundBalanceBefore?.balance,balanceAfter:refundBalanceAfter?.balance,accessBefore:refundAccessBefore,accessAfter:refundAccessAfter,webhook:refundWebhook.statusCode,replay:refundReplay.json().duplicate}));
    console.log(`TEST SUBSCRIPTION REFUND evidence subscription=${refundFixture.sub.id} invoice=${refundFixture.invoice.id} charge=${refundFixture.charge.id} refund=${providerRefund.id} refund_created_event=${refundCreatedEvent.id} event=${refundEvent.id} refund_minor=${providerRefund.amount} hold=${refundHold?.status} credits=${refundBalanceAfter?.balance}`);

    const disputeFixture=await createReviewSubscription('dispute','tok_createDispute','year');
    await db.transaction(async(tx:any)=>{
      await tx.execute(sql`SELECT id FROM "user" WHERE id=${disputeFixture.userId} FOR NO KEY UPDATE`);
      await applyEntry(tx,{userId:disputeFixture.userId,lot:'plan',amount:-300,entryType:'qa_spent_plan_credits',idempotencyKey:`qa-review:${qaRunId}:spent-plan`,refType:'qa',refId:disputeFixture.sub.id});
      await applyEntry(tx,{userId:disputeFixture.userId,lot:'pack',amount:250,entryType:'qa_existing_pack_credits',idempotencyKey:`qa-review:${qaRunId}:existing-pack`,refType:'qa',refId:disputeFixture.sub.id});
    });
    const [disputeBalanceBefore]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${disputeFixture.userId} AND lot='plan'`;
    const [disputePackBefore]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${disputeFixture.userId} AND lot='pack'`;
    const disputeAccessBefore=await frozen(disputeFixture.start*1000,async()=>subscriptionAllowsAppUse(await getPlanState(disputeFixture.userId)));
    const disputeEvent=await waitChargeRelatedEvent(stripe,'charge.dispute.created',disputeFixture.charge.id);
    const disputeWebhook=await signedWebhook(disputeEvent);
    const disputeReplay=await signedWebhook(disputeEvent);
    const disputeObject=disputeEvent.data.object as any;
    const [disputeHold]=await pg`SELECT id,kind,event_type,status,amount_minor,currency,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${disputeFixture.charge.id}`;
    const [disputeBalanceAfter]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${disputeFixture.userId} AND lot='plan'`;
    const [disputePackAfter]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${disputeFixture.userId} AND lot='pack'`;
    const disputeCreatedOk=disputeEvent.livemode===false&&id(disputeObject.charge)===disputeFixture.charge.id&&disputeWebhook.statusCode===200&&disputeReplay.statusCode===200&&disputeReplay.json().duplicate===true&&disputeHold?.kind==='disputed'&&disputeHold?.event_type==='charge.dispute.created'&&disputeHold?.status==='open'&&Number(disputeHold?.amount_minor)===46800&&disputeHold?.currency==='USD'&&disputeHold?.latest_event_id===disputeEvent.id&&Number(disputeBalanceBefore?.balance)===800&&Number(disputeBalanceAfter?.balance)===800&&Number(disputePackBefore?.balance)===250&&Number(disputePackAfter?.balance)===250&&disputeAccessBefore;
    ok('C12 signed Stripe TEST annual-plan dispute preserves existing access, 800 remaining plan credits, and 250 pack credits after 300 were spent',disputeCreatedOk,JSON.stringify({subscription:disputeFixture.sub.id,invoice:disputeFixture.invoice.id,charge:disputeFixture.charge.id,dispute:disputeObject.id,event:disputeEvent.id,hold:disputeHold,planBefore:disputeBalanceBefore?.balance,planAfter:disputeBalanceAfter?.balance,packBefore:disputePackBefore?.balance,packAfter:disputePackAfter?.balance,access:disputeAccessBefore,webhook:disputeWebhook.statusCode,replay:disputeReplay.json().duplicate}));
    console.log(`TEST SUBSCRIPTION DISPUTE evidence subscription=${disputeFixture.sub.id} invoice=${disputeFixture.invoice.id} charge=${disputeFixture.charge.id} dispute=${disputeObject.id} event=${disputeEvent.id} hold=${disputeHold?.status} plan_credits=${disputeBalanceAfter?.balance} pack_credits=${disputePackAfter?.balance}`);

    const pendingDispute=await stripe.disputes.retrieve(String(disputeObject.id));
    if(pendingDispute.livemode!==false||pendingDispute.status!=='needs_response')throw new Error(`Stripe TEST dispute was not ready for deterministic acceptance: ${pendingDispute.id} / ${pendingDispute.status}`);
    // Evidence submission can leave a dispute under_review rather than emit a terminal
    // event. Accept this isolated TEST dispute instead so Stripe emits a deterministic
    // charge.dispute.closed event; production behavior remains the manual-review hold.
    const acceptedDispute=await stripe.disputes.close(String(disputeObject.id));
    const closedEvent=await waitDisputeEvent(stripe,'charge.dispute.closed',String(disputeObject.id));
    const closedWebhook=await signedWebhook(closedEvent);
    const resolvedDispute=await stripe.disputes.retrieve(String(disputeObject.id));
    const [holdAfterProviderClosure]=await pg`SELECT status,event_type,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${disputeFixture.charge.id}`;
    const outOfOrderDisputeWebhook=await signedWebhook(disputeEvent);
    const [holdAfterLateCreate]=await pg`SELECT status,event_type,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${disputeFixture.charge.id}`;
    ok('C13 Stripe TEST dispute acceptance emits a closed event and late duplicate creation leaves the subscription hold open for owner review',resolvedDispute.livemode===false&&resolvedDispute.status==='lost'&&acceptedDispute.livemode===false&&acceptedDispute.status==='lost'&&closedEvent.livemode===false&&closedEvent.data.object.id===disputeObject.id&&closedEvent.data.object.status==='lost'&&closedWebhook.statusCode===200&&holdAfterProviderClosure?.status==='open'&&holdAfterProviderClosure?.event_type==='charge.dispute.closed'&&outOfOrderDisputeWebhook.statusCode===200&&outOfOrderDisputeWebhook.json().duplicate===true&&holdAfterLateCreate?.status==='open'&&holdAfterLateCreate?.event_type==='charge.dispute.closed'&&holdAfterLateCreate?.latest_event_id===closedEvent.id,JSON.stringify({dispute:resolvedDispute.id,status:resolvedDispute.status,acceptedStatus:acceptedDispute.status,createdEvent:disputeEvent.id,closedEvent:closedEvent.id,closedStatus:closedEvent.data.object.status,closedWebhook:closedWebhook.statusCode,holdAfterClose:holdAfterProviderClosure,lateCreate:outOfOrderDisputeWebhook.json(),holdAfterLateCreate}));
    console.log(`TEST SUBSCRIPTION DISPUTE CLOSE evidence dispute=${resolvedDispute.id} status=${resolvedDispute.status} closed_event=${closedEvent.id} hold=${holdAfterLateCreate?.status} latest=${holdAfterLateCreate?.latest_event_id}`);

    const reviewNote='Reviewed the Stripe TEST dispute outcome and account ledger; resume future monthly grants.';
    const resolution=await resolvePlanSaleReviewHold(String(disputeHold?.id??''),reviewNote);
    const [resolvedHold]=await pg`SELECT status,review_note,reviewed_by,reviewed_at FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${disputeFixture.charge.id}`;
    const {subscriptionCreditMonth}=await import('./plan-sale-terms.js');
    const nextGrantAt=subscriptionCreditMonth(new Date(disputeFixture.start*1000),1);
    const grantAfterResolution=await grantPlanSaleMonth(disputeFixture.userId,disputeFixture.sub.id,nextGrantAt);
    const [resolvedPlanBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${disputeFixture.userId} AND lot='plan'`;
    const [resolvedGrantCount]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${disputeFixture.userId} AND entry_type='grant_plan_monthly'`;
    const resolutionOk=resolution.statusCode===200&&resolution.json()?.hold?.status==='resolved'&&resolution.json()?.hold?.reviewedBy==='QA_ADMIN'&&resolution.json()?.futurePlanGrantsResumed===true&&resolvedHold?.status==='resolved'&&resolvedHold?.review_note===reviewNote&&resolvedHold?.reviewed_by==='QA_ADMIN'&&!!resolvedHold?.reviewed_at&&grantAfterResolution.applied===true&&Number(resolvedPlanBalance?.balance)===1100&&Number(resolvedGrantCount?.n)===2&&Number(resolvedGrantCount?.amount)===1400;
    ok('C14 authenticated admin resolves a Stripe TEST dispute hold with a written note and resumes the next annual-plan credit grant',resolutionOk,JSON.stringify({subscription:disputeFixture.sub.id,charge:disputeFixture.charge.id,event:disputeEvent.id,hold:resolvedHold,routeStatus:resolution.statusCode,route:resolution.json(),nextGrantAt:nextGrantAt.toISOString(),grantAfterResolution,balance:resolvedPlanBalance?.balance,grants:resolvedGrantCount}));
    console.log(`TEST SUBSCRIPTION DISPUTE RESOLUTION evidence subscription=${disputeFixture.sub.id} charge=${disputeFixture.charge.id} dispute=${resolvedDispute.id} hold=${disputeHold?.id} reviewed_by=${resolvedHold?.reviewed_by} grant_at=${nextGrantAt.toISOString()} balance=${resolvedPlanBalance?.balance} grants=${resolvedGrantCount?.n}`);
  }finally{
    for(const subscriptionId of cleanupSubscriptions){
      try{
        const current=await stripe.subscriptions.retrieve(subscriptionId);
        if(current.livemode!==false)throw new Error('Refusing to clean a non-TEST recovery subscription');
        if(!['canceled','incomplete_expired'].includes(current.status))await stripe.subscriptions.cancel(subscriptionId,{invoice_now:false,prorate:false} as any);
      }catch(error){console.warn(`Stripe TEST recovery subscription cleanup needs review for ${subscriptionId}: ${String(error)}`)}
    }
    if(clockId){
      try{
        let clock=await stripe.testHelpers.testClocks.retrieve(clockId);
        if(clock.livemode!==false)throw new Error('Refusing to clean a non-TEST recovery clock');
        if(clock.status==='advancing')clock=await readyClock(stripe,clockId);
        if(clock.status==='ready')await stripe.testHelpers.testClocks.del(clockId);
      }catch(error){console.warn(`Stripe TEST recovery clock cleanup needs review for ${clockId}: ${String(error)}`)}
    }
    if(recoverySaleId){
      try{
        const productsById=new Map<string,any>();
        for(const priceId of recoveryPriceIds){
          const price=await stripe.prices.retrieve(priceId);
          if(price.livemode!==false||price.metadata?.sale_id!==recoverySaleId||price.metadata?.plan_key!=='plan_pro')throw new Error(`Refusing to clean unrelated recovery price ${priceId}`);
          const productId=id(price.product);
          if(productId)productsById.set(productId,await stripe.products.retrieve(productId));
        }
        if(recoveryPublicationStarted){
          for(let attempt=0;attempt<5;attempt++){
            const page=await stripe.products.search({query:`metadata['sale_id']:'${recoverySaleId}' AND metadata['plan_key']:'plan_pro'`,limit:100});
            for(const product of page.data)productsById.set(product.id,product);
            if(productsById.size||page.data.length)break;
            await sleep(1000);
          }
        }
        for(const product of productsById.values()){
          if(product.livemode!==false||product.metadata?.sale_id!==recoverySaleId||product.metadata?.plan_key!=='plan_pro')throw new Error(`Refusing to clean unrelated recovery product ${product.id}`);
          const prices=await stripe.prices.list({product:product.id,limit:100});
          for(const price of prices.data){
            if(price.metadata?.sale_id!==recoverySaleId||price.metadata?.plan_key!=='plan_pro')continue;
            if(price.livemode!==false)throw new Error(`Refusing to clean non-TEST recovery price ${price.id}`);
            if(price.active)await stripe.prices.update(price.id,{active:false});
          }
          if(product.active)await stripe.products.update(product.id,{active:false});
        }
        if(recoveryPublicationStarted&&!productsById.size)throw new Error(`No TEST product was found to verify cleanup for recovery sale ${recoverySaleId}`);
        for(const product of productsById.values()){
          const finalProduct=await stripe.products.retrieve(product.id);
          if(finalProduct.active||finalProduct.livemode||finalProduct.metadata?.sale_id!==recoverySaleId)throw new Error(`Recovery product cleanup verification failed for ${product.id}`);
          const prices=await stripe.prices.list({product:product.id,limit:100});
          for(const price of prices.data){
            if(price.metadata?.sale_id!==recoverySaleId)continue;
            if(price.active||price.livemode||price.metadata?.plan_key!=='plan_pro')throw new Error(`Recovery price cleanup verification failed for ${price.id}`);
          }
        }
      }catch(error){console.warn(`Stripe TEST recovery sale cleanup needs review for ${recoverySaleId}: ${String(error)}`)}
    }
  }
}
