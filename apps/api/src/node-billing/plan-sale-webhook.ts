import{saleCheckoutAmountMatches,saleInvoiceAmountMatches}from'./plan-sale-totals.js';
import{db}from'../db/index.js';import{sql}from'drizzle-orm';import{WebhookPermanent,WebhookTransient}from'./errors.js';import{findPlanSalePrice,bindPlanSaleSubscription}from'./plan-sales.js';import{grantPlanSaleMonth}from'./plan-sale-credits.js';import{salePeriodBindingError}from'./plan-sale-terms.js';import{expectedStripeLivemode}from'./stripe.js';import{planChangeSchemaReady,hasAnyVersion,activePlanChangeRequest,currentBinding,transitionCurrentBinding}from'./plan-current-binding.js';
const fail=(code:string):never=>{throw new WebhookPermanent(code,'購入時のUSDプラン条件を確認できません。')};
/** After an approved immediate interval switch (monthly->yearly), Stripe resets the live
 * billing_cycle_anchor to the switch time, but the ORIGINAL purchase anchor owns the
 * monthly credit cadence (approved: same monthly credit rule, balance preserved). Bind
 * renewals with the stored original anchor - the immutable-facts guard in
 * bindPlanSaleSubscription would otherwise permanently reject every renewal invoice
 * after the switch. First purchase (no row) binds the live anchor as before. */
async function originalBindAnchor(tx:any,subscriptionId:string,liveAnchor:number):Promise<Date>{
 const row=(await tx.execute(sql`SELECT credit_anchor FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subscriptionId}`))[0];
 return row?new Date(row.credit_anchor as string):new Date(liveAnchor*1000);
}
export async function verifySaleCheckout(client:any,intent:any,session:any,expectedLivemode?:boolean){
 const price=await findPlanSalePrice(String(intent.stripePriceId??''));if(!price)return false;if(price.sale.plan_key!==intent.itemKey)fail('sale_plan_mismatch');
 // Lane check is environment-relative: live objects are REQUIRED in production and
 // rejected in development (and vice versa), so a cross-mode replay never fulfills.
 const expected=expectedLivemode??await expectedStripeLivemode();
 if(session.livemode!==expected||session.currency!=='usd'||!saleCheckoutAmountMatches(session,price.amountMinor)||session.payment_status!=='paid'||session.mode!=='subscription')fail('sale_checkout_mismatch');
 const subId=typeof session.subscription==='string'?session.subscription:session.subscription?.id;if(!subId)fail('missing_subscription');
 const sub=await client.subscriptions.retrieve(subId);const customer=typeof sub.customer==='string'?sub.customer:sub.customer?.id;
 if(sub.livemode!==expected||sub.status!=='active'||sub.metadata?.userId!==intent.userId||sub.metadata?.itemKey!==intent.itemKey||customer!==intent.stripeCustomerId||String(session.customer)!==customer||sub.items?.data?.length!==1||sub.items.data[0].price?.id!==intent.stripePriceId||(sub.items.data[0].quantity??1)!==1)fail('sale_subscription_mismatch');
 await db.transaction(async tx=>{await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);const cur=(await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];if(cur?.stripe_test_customer_id!==customer||(cur.stripe_subscription_id&&cur.plan_key&&cur.stripe_subscription_id!==subId))fail('sale_customer_mismatch');await tx.execute(sql`UPDATE studio_billing_customers SET plan_key=${intent.itemKey},stripe_subscription_id=${subId},updated_at=now() WHERE user_id=${intent.userId}`);await tx.execute(sql`UPDATE studio_billing_checkout_intents SET status='completed',stripe_subscription_id=${subId},updated_at=now() WHERE id=${intent.id}::uuid`)});return true;
}
export async function fulfillSaleInvoice(client:any,intent:any,invoice:any,expectedLivemode?:boolean){
 const price=await findPlanSalePrice(String(intent.stripePriceId??''));if(!price)return false;if(price.sale.plan_key!==intent.itemKey)fail('sale_plan_mismatch');
 const expected=expectedLivemode??await expectedStripeLivemode();
 const subId=invoice.parent?.subscription_details?.subscription??invoice.subscription;const sub=await client.subscriptions.retrieve(String(subId));const customer=typeof sub.customer==='string'?sub.customer:sub.customer?.id;
 const reason=String(invoice.billing_reason??'');
 // Proration/update invoices are the plan-change lane (provider-proof verification by the
 // request module), NEVER a full-cycle grant here. Only genuine first-purchase and cycle
 // invoices fulfill.
 if(reason!=='subscription_create'&&reason!=='subscription_cycle')fail('sale_invoice_not_cycle');
 const lines=invoice.lines?.data??[];if(invoice.lines?.has_more||lines.length!==1)fail('sale_invoice_lines');const line=lines[0],linePrice=line.pricing?.price_details?.price??line.price?.id;
 // Plan-change state (schema-gated: absent tables => no versions/requests can exist).
 const changeReady=await planChangeSchemaReady(db);
 const active=changeReady?await activePlanChangeRequest(db,String(subId),intent.userId):null;
 const versioned=changeReady?await hasAnyVersion(db,String(subId),intent.userId):false;
 if(reason==='subscription_create'||(!active&&!versioned)){
  // ORIGINAL first-purchase/unchanged-subscription path: byte-identical pre-plan-change
  // semantics, original immutable purchase facts.
  if(invoice.livemode!==expected||sub.livemode!==expected||invoice.status!=='paid'||invoice.currency!=='usd'||!saleInvoiceAmountMatches(invoice,price.amountMinor)||sub.status!=='active'||sub.metadata?.userId!==intent.userId||sub.metadata?.itemKey!==intent.itemKey||String(invoice.customer)!==customer||customer!==intent.stripeCustomerId||sub.items?.data?.length!==1||sub.items.data[0].price?.id!==intent.stripePriceId||(sub.items.data[0].quantity??1)!==1)fail('sale_invoice_mismatch');
  if(linePrice!==intent.stripePriceId||(line.quantity??1)!==1||line.amount!==price.amountMinor||line.currency!=='usd')fail('sale_invoice_line_mismatch');
  // Canonical period/anchor/calendar binding (shared helper; identical error codes).
  const periodError=salePeriodBindingError(line,Number(sub.billing_cycle_anchor),price.interval);if(periodError)fail(periodError);
  const anchor=Number(sub.billing_cycle_anchor),end=Number(line.period.end);
  await db.transaction(async tx=>{await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);const bindAnchor=await originalBindAnchor(tx,String(subId),anchor);const cur=(await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];if(cur?.stripe_test_customer_id!==customer||cur?.stripe_subscription_id!==String(subId)||cur?.plan_key!==intent.itemKey)fail('stale_subscription');await bindPlanSaleSubscription(tx,{subscriptionId:String(subId),userId:intent.userId,planKey:intent.itemKey,saleId:String(price.sale.id),interval:price.interval as 'month'|'year',stripePriceId:intent.stripePriceId,anchor:bindAnchor,paidThrough:new Date(end*1000)});await tx.execute(sql`UPDATE studio_billing_customers SET plan_current_period_end=greatest(coalesce(plan_current_period_end,'epoch'::timestamp),${new Date(end*1000).toISOString()}::timestamptz),updated_at=now() WHERE user_id=${intent.userId}`)});
  await grantPlanSaleMonth(intent.userId,String(subId));return true;
 }
 // CHANGED-SUBSCRIPTION cycle path: validate against the EFFECTIVE CURRENT version, never
 // the original checkout facts. Identity checks are plan-version-independent.
 if(invoice.livemode!==expected||sub.livemode!==expected||invoice.status!=='paid'||invoice.currency!=='usd'||sub.status!=='active'||sub.metadata?.userId!==intent.userId||String(invoice.customer)!==customer||customer!==intent.stripeCustomerId||sub.items?.data?.length!==1||(sub.items.data[0].quantity??1)!==1)fail('sale_invoice_mismatch');
 const effective0=await currentBinding(db,String(subId),intent.userId);if(!effective0)fail('sale_invoice_mismatch');
 const effective=effective0!; // guarded above (const-arrow fail() does not narrow for tsc)
 const snap=active?.change_snapshot as any,targetPrice=snap?.target?.priceId;
 const applies=!!active&&linePrice===targetPrice;
 // Recoverable transition race: the invoice applying a durable request arrived before the
 // request reached a provider-verified state - RETRY (transient), never permanently skip.
 if(applies&&!['verified','scheduled'].includes(String(active.status)))throw new WebhookTransient('plan_change_transition_pending','プラン変更の反映を確認中です。');
 if(!applies&&(sub.items.data[0].price?.id!==effective.stripePriceId||!saleInvoiceAmountMatches(invoice,effective.amountMinor)||linePrice!==effective.stripePriceId||(line.quantity??1)!==1||line.amount!==effective.amountMinor||line.currency!=='usd')){
  // Late-committing request targeting THIS price: recoverable; otherwise permanent.
  const late=await activePlanChangeRequest(db,String(subId),intent.userId);
  if(late&&(late.change_snapshot as any)?.target?.priceId===linePrice)throw new WebhookTransient('plan_change_transition_pending','プラン変更の反映を確認中です。');
  fail('sale_invoice_line_mismatch');
 }
 // Canonical period/anchor/calendar binding against the version being validated.
 const periodError=salePeriodBindingError(line,Number(sub.billing_cycle_anchor),applies?snap.target.interval:effective.interval);if(periodError)fail(periodError);
 const anchor=Number(sub.billing_cycle_anchor),end=Number(line.period.end);
 let heldBoundary=false;
 await db.transaction(async tx=>{
  await tx.execute(sql`SELECT id FROM "user" WHERE id=${intent.userId} FOR NO KEY UPDATE`);
  const bindAnchor=await originalBindAnchor(tx,String(subId),anchor);
  let eff=effective;
  if(applies){
   // Transactional transition seam: verified provider fact is the request-bound paid
   // invoice (upgrade: bound proration invoice; downgrade: THIS paid cycle invoice).
   // Commits the new current version + customer plan_key + request finalization BEFORE
   // any new-period grant below. Upgrades also issue the APPROVED prorated topup in the
   // same transaction, based on the durable pinned prorationAt (same basis as payment).
   const seam=await transitionCurrentBinding(tx,{requestId:String(active.id),userId:intent.userId,providerInvoiceId:String(active.kind)==='upgrade'?String(active.invoice_id??''):String(invoice.id??'')});
   if((seam as any).held===true){heldBoundary=true;return} // commit ONLY the durable renewal-boundary hold
   eff=seam as any;
   if(sub.items.data[0].price?.id!==eff.stripePriceId||!saleInvoiceAmountMatches(invoice,eff.amountMinor)||(line.quantity??1)!==1||line.amount!==eff.amountMinor||line.currency!=='usd')fail('sale_invoice_line_mismatch');
  }
  const cur=(await tx.execute(sql`SELECT * FROM studio_billing_customers WHERE user_id=${intent.userId}`))[0];if(cur?.stripe_test_customer_id!==customer||cur?.stripe_subscription_id!==String(subId)||cur?.plan_key!==eff.planKey)fail('stale_subscription');
  // paid_through extends on the ORIGINAL immutable purchase binding (unchanged facts).
  await bindPlanSaleSubscription(tx,{subscriptionId:String(subId),userId:intent.userId,planKey:intent.itemKey,saleId:String(price.sale.id),interval:price.interval as 'month'|'year',stripePriceId:intent.stripePriceId,anchor:bindAnchor,paidThrough:new Date(end*1000)});
  await tx.execute(sql`UPDATE studio_billing_customers SET plan_current_period_end=greatest(coalesce(plan_current_period_end,'epoch'::timestamp),${new Date(end*1000).toISOString()}::timestamptz),updated_at=now() WHERE user_id=${intent.userId}`);
 });
 // Renewal-boundary hold committed above: the invoice stays retryable until reconciliation
 // resolves the held request (transient, never a permanent skip, never a guessed grant).
 if(heldBoundary)throw new WebhookTransient('plan_change_transition_pending','プラン変更の反映を確認中です。');
 // New-period grant reads the effective CURRENT version (post-transition when applied).
 await grantPlanSaleMonth(intent.userId,String(subId));return true;
}
