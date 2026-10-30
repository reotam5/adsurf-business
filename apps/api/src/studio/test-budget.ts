import {AsyncLocalStorage}from'node:async_hooks';import{and,eq,sql}from'drizzle-orm';import{studioTestBudgets,studioProviderCalls}from'../db/schema.js';
const context=new AsyncLocalStorage<{taskId:string;userId:string}>();
export function withPaidTask<T>(task:{id:string;userId:string},run:()=>Promise<T>){return context.run({taskId:task.id,userId:task.userId},run)}
// No automatic budget creation and no automatic retries. The grant must be set
// deliberately from the actual original user authority after currency resolution.
export async function reserveTestCall(stage:'text'|'image'|'video',model:string,maxMicrousd:number){
 if(process.env.NODE_ENV!=='development')return null;
 if(stage==='video')throw new Error('Video calls are outside this development test grant');
 const ctx=context.getStore(),budgetId=process.env.STUDIO_TEST_BUDGET_ID;if(!ctx||!budgetId)throw new Error('No scoped development spending grant');
 if(!Number.isSafeInteger(maxMicrousd)||maxMicrousd<=0)throw new Error('Unverified provider call cap');
 const {db}=await import('../db/index.js');const id=`${ctx.taskId}:${stage}`;
 await db.transaction(async tx=>{const[b]=await tx.select().from(studioTestBudgets).where(eq(studioTestBudgets.id,budgetId)).for('update');if(!b||!b.enabled||b.userId!==ctx.userId||b.currency!=='USD'||b.expiresAt.getTime()<=Date.now())throw new Error('Development spending grant unavailable');
  const[existing]=await tx.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,id));if(existing)throw new Error('Provider call already attempted; reconcile before retry');
  const[used]=await tx.select({amount:sql<number>`coalesce(sum(coalesce(${studioProviderCalls.actualMicrousd},${studioProviderCalls.reservedMicrousd})),0)`}).from(studioProviderCalls).where(eq(studioProviderCalls.budgetId,budgetId));if(Number(used?.amount??0)+maxMicrousd>b.capMicrousd)throw new Error('Cumulative development test budget would be exceeded');
  await tx.insert(studioProviderCalls).values({id,budgetId,taskId:ctx.taskId,stage,model,reservedMicrousd:maxMicrousd});});return id;
}
export async function settleTestCall(id:string|null,credits:number){if(!id)return;const {db}=await import('../db/index.js');if(!Number.isFinite(credits)||credits<0)throw new Error('Actual provider spend is unverified');const actual=Math.ceil(credits*5000);const[call]=await db.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,id));if(!call)throw new Error('Provider spending reservation missing');await db.update(studioProviderCalls).set({actualMicrousd:actual,state:actual>call.reservedMicrousd?'overrun':'complete'}).where(and(eq(studioProviderCalls.id,id),eq(studioProviderCalls.state,'reserved')));if(actual>call.reservedMicrousd){await db.update(studioTestBudgets).set({enabled:false}).where(eq(studioTestBudgets.id,call.budgetId));throw new Error('Provider exceeded verified call cap. All further test spending stopped')}}
