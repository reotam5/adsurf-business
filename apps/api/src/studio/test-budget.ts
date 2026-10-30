import {AsyncLocalStorage}from'node:async_hooks';import{and,eq,sql}from'drizzle-orm';import{studioTestBudgets,studioProviderCalls}from'../db/schema.js';
const context=new AsyncLocalStorage<{taskId:string;userId:string;stepId?:string}>();
export function withPaidTask<T>(task:{id:string;userId:string},run:()=>Promise<T>){return context.run({taskId:task.id,userId:task.userId},run)}
export function withPaidStep<T>(stepId:string,run:()=>Promise<T>){const ctx=context.getStore();if(!ctx||!/^[-a-z0-9]{1,64}$/.test(stepId))throw new Error('Invalid paid step');return context.run({...ctx,stepId},run)}
// No automatic budget creation and no automatic retries. The grant must be set
// deliberately from the actual original user authority after currency resolution.
export async function reserveTestCall(stage:'text'|'image'|'video',model:string,maxMicrousd:number){
 if(process.env.NODE_ENV!=='development')return null;
 if(stage==='video')throw new Error('Video calls are outside this development test grant');
 const ctx=context.getStore(),budgetId=process.env.STUDIO_TEST_BUDGET_ID;if(!ctx||!budgetId)throw new Error('No scoped development spending grant');
 if(!Number.isSafeInteger(maxMicrousd)||maxMicrousd<=0)throw new Error('Unverified provider call cap');
 const {db}=await import('../db/index.js');const id=`${ctx.taskId}:${stage}${ctx.stepId?":"+ctx.stepId:""}`;
 await db.transaction(async tx=>{const[b]=await tx.select().from(studioTestBudgets).where(eq(studioTestBudgets.id,budgetId)).for('update');if(!b||!b.enabled||b.userId!==ctx.userId||b.currency!=='USD'||b.expiresAt.getTime()<=Date.now())throw new Error('Development spending grant unavailable');
  const[existing]=await tx.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,id));if(existing)throw new Error('Provider call already attempted; reconcile before retry');
  const[used]=await tx.select({amount:sql<number>`coalesce(sum(coalesce(${studioProviderCalls.actualMicrousd},${studioProviderCalls.reservedMicrousd})),0)`}).from(studioProviderCalls).where(eq(studioProviderCalls.budgetId,budgetId));if(Number(used?.amount??0)+maxMicrousd>b.capMicrousd)throw new Error('Cumulative development test budget would be exceeded');
  await tx.insert(studioProviderCalls).values({id,budgetId,taskId:ctx.taskId,stage,model,reservedMicrousd:maxMicrousd});});return id;
}
export async function settleTestCall(id:string|null,credits:number){
 if(!id)return;const {db}=await import('../db/index.js');if(!Number.isFinite(credits)||credits<0)throw new Error('Actual provider spend is unverified');const actual=Math.ceil(credits*5000);if(!Number.isSafeInteger(actual))throw new Error('Actual provider spend exceeds supported accounting range');
 const [found]=await db.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,id));if(!found)throw new Error('Provider spending reservation missing');
 const overrun=await db.transaction(async tx=>{
  // Same lock order as reservation: no new call can slip between recording an
  // overrun and disabling the cumulative grant.
  await tx.select().from(studioTestBudgets).where(eq(studioTestBudgets.id,found.budgetId)).for('update');
  const[call]=await tx.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,id)).for('update');if(!call)throw new Error('Provider spending reservation missing');
  if(call.state!=='reserved'){if(call.actualMicrousd!==actual)throw new Error('Provider usage changed; reconciliation required');return call.state==='overrun'}
  const exceeded=actual>call.reservedMicrousd;await tx.update(studioProviderCalls).set({actualMicrousd:actual,state:exceeded?'overrun':'complete'}).where(eq(studioProviderCalls.id,id));
  if(exceeded)await tx.update(studioTestBudgets).set({enabled:false}).where(eq(studioTestBudgets.id,call.budgetId));return exceeded;
 });if(overrun)throw new Error('Provider exceeded verified call cap. All further test spending stopped');
}
