// Internal orchestrator. Not registered/enabled. All provider writes use durable stage
// records; any unknown write is read-reconciled, never blindly replayed after 24h.
import {BillingError}from'./errors.js';import type{ChangePlan}from'./plan-change-policy.js';
import type{PlanChangeDeps}from'./plan-change-service.js';import{readCanonicalChange}from'./plan-change-provider.js';
import{reservePlanChange,findOwnedPlanChangeKey,getOwnedPlanChange,beginScheduleCreate,bindPlanChangeSchedule,beginScheduleUpdate,recordScheduledDowngrade,holdPlanChange,expireReleasedDowngrade}from'./plan-change-requests.js';
import{buildDowngradeSchedulePayload,verifyScheduledDowngrade,verifyScheduleBase,type SchedulePayload}from'./plan-change-schedule.js';
const id=(x:any)=>typeof x==='string'?x:x?.id??null;function fail(code:string):never{throw new BillingError(code,'Plan change could not be verified.',409)}
function gate(){if(process.env.STUDIO_PLAN_CHANGES_ENABLED!=='1')fail('plan_changes_disabled')}
export async function prepareDowngrade(deps:PlanChangeDeps,userId:string,key:string,targetKey:string,interval:'month'|'year'){
 gate();const old=await findOwnedPlanChangeKey(userId,key);if(old){const c=old.change_snapshot as ChangePlan;if(c.target.planKey!==targetKey||c.target.interval!==interval||c.kind!=='downgrade')fail('plan_change_request_conflict');return old}
 const current=await deps.current(userId),target=await deps.target(targetKey,interval);const change=await readCanonicalChange(deps.client,userId,current,target,deps.now());if(change.kind!=='downgrade')fail('plan_change_not_downgrade');return reservePlanChange(userId,key,change.current,change.target,deps.now());
}
export async function confirmDowngrade(deps:PlanChangeDeps,userId:string,requestId:string){gate();if(!deps.fulfillmentReady())fail('plan_change_fulfillment_not_ready');const r=await getOwnedPlanChange(userId,requestId);if(!r)fail('plan_change_not_found');const c=r.change_snapshot as ChangePlan;if(c.kind!=='downgrade')fail('plan_change_not_downgrade');if(r.status!=='prepared')return reconcileDowngrade(deps,userId,requestId);
 await readCanonicalChange(deps.client,userId,c.current,c.target,deps.now());const start=await beginScheduleCreate(userId,requestId,deps.now());
 try{const created=await deps.client.subscriptionSchedules.create({from_subscription:c.current.subscriptionId},{idempotencyKey:start.schedule_create_key});
  const sub=await deps.client.subscriptions.retrieve(c.current.subscriptionId);const schedule=await deps.client.subscriptionSchedules.retrieve(id(created));
  // Verify owner/mode/current facts before binding the id returned by creation.
  verifyScheduleBase(c,sub,schedule);if(schedule.id!==id(created))fail('plan_change_schedule_unverified');await bindPlanChangeSchedule(userId,requestId,schedule.id);
  return await updateOwnedSchedule(deps,userId,requestId,c,sub,schedule);
 }catch{await holdPlanChange(userId,requestId,'provider_outcome_unknown');return{status:'held' as const}}
}
async function updateOwnedSchedule(deps:PlanChangeDeps,userId:string,requestId:string,c:ChangePlan,sub:any,schedule:any):Promise<any>{
 await readCanonicalChange(deps.client,userId,c.current,c.target,deps.now(),schedule.id);
 const payload=buildDowngradeSchedulePayload(c,sub,schedule);const staged=await beginScheduleUpdate(userId,requestId,payload,deps.now());
 await deps.client.subscriptionSchedules.update(schedule.id,payload,{idempotencyKey:staged.schedule_update_key});
 return reconcileDowngrade(deps,userId,requestId);
}
export async function reconcileDowngrade(deps:PlanChangeDeps,userId:string,requestId:string):Promise<any>{gate();const r=await getOwnedPlanChange(userId,requestId);if(!r)fail('plan_change_not_found');if(['finalized','expired'].includes(String(r.status)))return{status:r.status};const c=r.change_snapshot as ChangePlan;if(c.kind!=='downgrade')fail('plan_change_not_downgrade');
 try{if(!r.schedule_id){
  // A create may have succeeded at Stripe while its response was lost before the
  // schedule id reached Postgres. The durable create-sent marker forbids another
  // create; recover only the schedule already attached to the exact owned subscription.
  if(!r.schedule_create_sent_at){await holdPlanChange(userId,requestId,'provider_outcome_unknown');return{status:'held' as const}}
  const current=await deps.client.subscriptions.retrieve(c.current.subscriptionId);
  if(current?.id!==c.current.subscriptionId||current.livemode!==c.current.livemode||id(current.customer)!==c.current.customerId||current.metadata?.userId!==userId)fail('plan_change_provider_binding_mismatch');
  const attached=id(current.schedule);
  if(!attached){await holdPlanChange(userId,requestId,'provider_outcome_unknown');return{status:'held' as const}}
  const recovered=await deps.client.subscriptionSchedules.retrieve(attached);
  verifyScheduleBase(c,current,recovered);
  if(recovered.id!==attached)fail('plan_change_schedule_unverified');
  await bindPlanChangeSchedule(userId,requestId,attached);
  return await updateOwnedSchedule(deps,userId,requestId,c,current,recovered);
 }
  const sub=await deps.client.subscriptions.retrieve(c.current.subscriptionId),schedule=await deps.client.subscriptionSchedules.retrieve(r.schedule_id);
  if(schedule?.id!==r.schedule_id||schedule.livemode!==c.current.livemode||id(schedule.customer)!==c.current.customerId||id(schedule.subscription??schedule.released_subscription)!==c.current.subscriptionId||sub.metadata?.userId!==userId||sub.id!==c.current.subscriptionId||sub.livemode!==c.current.livemode||id(sub.customer)!==c.current.customerId)fail('plan_change_provider_binding_mismatch');
  if(['released','canceled'].includes(schedule.status)&&!sub.schedule&&!sub.pending_update&&sub.status==='active'&&sub.items?.data?.length===1&&sub.items.data[0].id===c.current.itemId&&id(sub.items.data[0].price)===c.current.priceId){await expireReleasedDowngrade(userId,requestId,{scheduleId:schedule.id,subscriptionId:sub.id,customerId:c.current.customerId,livemode:c.current.livemode,released:true,unchangedPriceId:c.current.priceId,noSchedule:true,noPending:true});return{status:'expired'}}
  if(!r.schedule_update_sent_at){verifyScheduleBase(c,sub,schedule);return await updateOwnedSchedule(deps,userId,requestId,c,sub,schedule)}
  verifyScheduledDowngrade(c,sub,schedule,r.schedule_payload as SchedulePayload);await recordScheduledDowngrade(userId,requestId,String(r.schedule_id));return{status:'scheduled' as const,effectiveAt:c.current.periodEnd};
 }catch{await holdPlanChange(userId,requestId,'provider_conflict');return{status:'held' as const}}
}
