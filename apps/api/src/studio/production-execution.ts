import{validateSceneSpecSheets}from'./spec-sheet-gate.js';
import {and,eq} from 'drizzle-orm';
import {db} from '../db/index.js';
import {projects,studioProjects,studioTasks,studioEvents} from '../db/schema.js';
import {reserveCreditsInTransaction,settleReservedCredits} from '../credit-reservations.js';
import {buildProductionBudget,signProductionBudget,verifyProductionBudget} from './production-budget.js';
import {getStudioPriceCard} from './pricing.js';
import {makeProductionBatch,productionSchedule,productionTaskRequestId,rebindProductionItem,type ProductionBatch} from './production-scheduler.js';
import {current,getNode,saveNode,makeFirstCut,approvedReferenceNodes,StudioError,type StudioDocument} from './domain.js';
import {resolveProjectImage} from './media.js';import {templateFor} from './templates.js';import type {BoundReference} from './prompt-pipeline.js';
export async function quoteProduction(input:{projectId:string;userId:string;planId:string;requestId:string;revision:number;mode:'images'|'full'}){
 const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,input.projectId),eq(projects.userId,input.userId)));if(!p)throw new StudioError(404,'Project not found');
 const [state]=await db.select().from(studioProjects).where(eq(studioProjects.projectId,input.projectId));if(!state||state.revision!==input.revision)throw new StudioError(409,'Project changed');
 const quote=buildProductionBudget(state.document as StudioDocument,input,getStudioPriceCard());return {quote,quoteToken:signProductionBudget(quote,process.env.STUDIO_QUOTE_SECRET??'')};
}
export async function acceptProduction(input:{projectId:string;userId:string;planId:string;requestId:string;revision:number;mode:'images'|'full';quoteToken:string}){
 if(process.env.STUDIO_AI_ENABLED!=='true'||process.env.STUDIO_IMAGE_ENABLED!=='true'||input.mode==='full'&&process.env.STUDIO_VIDEO_ENABLED!=='true')throw new StudioError(503,'Requested production capabilities are not enabled');
 return db.transaction(async tx=>{
  const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,input.projectId),eq(projects.userId,input.userId))).for('update');if(!project)throw new StudioError(404,'Project not found');
  const [old]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,input.projectId),eq(studioTasks.requestId,input.requestId)));if(old){if(old.kind!=='production'||(old.input as any).planId!==input.planId||(old.input as any).mode!==input.mode)throw new StudioError(409,'Request belongs to another operation');return {taskId:old.id,replayed:true}}
  const [event]=await tx.select().from(studioEvents).where(and(eq(studioEvents.projectId,input.projectId),eq(studioEvents.requestId,input.requestId)));if(event)throw new StudioError(409,'Request belongs to an edit');
  const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,input.projectId)).for('update');if(!state||state.revision!==input.revision)throw new StudioError(409,'Project changed');
  const doc=state.document as StudioDocument,quote=verifyProductionBudget(input.quoteToken,process.env.STUDIO_QUOTE_SECRET??'',doc,input,getStudioPriceCard());
  const active=await tx.select().from(studioTasks).where(eq(studioTasks.projectId,input.projectId));
  if(active.some(t=>t.kind==='production'&&!['complete','cancelled'].includes(t.state)))throw new StudioError(409,'Review or cancel the current production first');
  if(active.some(t=>['image','video'].includes(t.kind)&&!['complete','failed','review-required','cancelled'].includes(t.state)&&quote.items.some(i=>i.nodeId===(t.input as any).nodeId)))throw new StudioError(409,'A selected material already has work in progress');
  const batch=makeProductionBatch(doc,quote,`production:${input.projectId}:${input.requestId}`);
  // Every item is allocated in one DB transaction, preserving original credit buckets.
  // Existing per-task settlement consumes these allocations; there is no second parent charge.
  for(const item of batch.items){const requestId=productionTaskRequestId(batch.id,item.key),reservationKey=`studio:${input.projectId}:${requestId}`;
   if(active.some(t=>t.requestId===requestId))throw new StudioError(409,'Production child request collision');
   const reserved=await reserveCreditsInTransaction(tx,{userId:input.userId,projectId:input.projectId,amount:item.appCredits,kind:'studio_reserve',description:'Approved whole-production item reservation',idempotencyKey:reservationKey});if(!reserved.ok)throw new StudioError(402,'Not enough credits for the complete approved scope');
   const [child]=await tx.insert(studioTasks).values({projectId:input.projectId,userId:input.userId,requestId,baseRevision:state.revision,kind:item.kind,state:'waiting-dependencies',input:{productionId:batch.id,productionKey:item.key,nodeId:item.nodeId,nodeVersion:item.version,billing:{quote:{...item},reservationKey}}}).returning();item.taskId=child.id;
  }
  const [parent]=await tx.insert(studioTasks).values({projectId:input.projectId,userId:input.userId,requestId:input.requestId,baseRevision:state.revision,kind:'production',state:'active',input:{planId:input.planId,mode:input.mode},output:batch}).returning();return {taskId:parent.id,replayed:false};
 });
}
export async function advanceProduction(parent:typeof studioTasks.$inferSelect,resolveImage:typeof resolveProjectImage=resolveProjectImage){
 return db.transaction(async tx=>{
  await tx.select({id:projects.id}).from(projects).where(eq(projects.id,parent.projectId)).for('update');
  const [latest]=await tx.select().from(studioTasks).where(eq(studioTasks.id,parent.id)).for('update');if(!latest||latest.state!=='active')return;
  const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,parent.projectId)).for('update');if(!state)throw new Error('Production document missing');
  const doc=structuredClone(state.document) as StudioDocument,batch=structuredClone(latest.output) as ProductionBatch;
  const tasks=await tx.select().from(studioTasks).where(eq(studioTasks.projectId,parent.projectId));const decision=productionSchedule(doc,batch,tasks);
  if(decision.paused){batch.state='paused';batch.reason=decision.reason??undefined;await tx.update(studioTasks).set({state:'paused',error:batch.reason,output:batch,updatedAt:new Date()}).where(eq(studioTasks.id,parent.id));return}
  const allApproved=batch.items.every(i=>{const t=tasks.find(t=>t.id===i.taskId),n=getNode(doc,i.nodeId);return t?.state==='complete'&&n.currentVersion===i.version+1&&n.approvedVersion===n.currentVersion&&current(n).origin==='generation'&&current(n).content.assetId===(t.output as any)?.assetId});
  if(allApproved){batch.state='complete';if(batch.approvedBudget.mode==='full'&&!doc.nodes.some(n=>n.kind==='composition')){const plan=doc.productionPlans!.find(p=>p.id===batch.planId)!,clipIds=plan.plan.materials.filter(m=>m.kind==='clip').map(m=>plan.bindings[m.key]);if(clipIds.length){const composition=makeFirstCut(doc,clipIds);saveNode(doc,{kind:'composition',content:{title:'First cut',description:'Editable approved scenes, timing, transitions and text. No unlicensed music added.',prompt:'',composition},dependencyIds:clipIds,origin:'assistant'})}}if(!doc.messages.some(m=>m.id===`production-complete:${batch.id}`)){doc.messages.push({id:`production-complete:${batch.id}`,role:'assistant',createdAt:new Date().toISOString(),text:batch.approvedBudget.mode==='images'?'画像素材の制作と確認が完了しました。動画生成はこの予算には含まれていません。':'素材とシーン動画の確認が完了しました。編集可能なファーストカットを準備しました。既存の編集内容は上書きしません。'});await tx.update(studioProjects).set({document:doc,revision:state.revision+1,updatedAt:new Date()}).where(eq(studioProjects.projectId,parent.projectId))}await tx.update(studioTasks).set({state:'complete',output:batch,updatedAt:new Date()}).where(eq(studioTasks.id,parent.id));return}
  for(const ready of decision.ready){const item=batch.items.find(i=>i.key===ready.key)!,child=tasks.find(t=>t.id===item.taskId);if(!child||child.state!=='waiting-dependencies')throw new Error('Production child missing or already claimed');
   // Capability check at EACH scheduling boundary. Video never piggybacks image approval.
   if(process.env.STUDIO_AI_ENABLED!=='true'||process.env.STUDIO_IMAGE_ENABLED!=='true'||item.kind==='video'&&process.env.STUDIO_VIDEO_ENABLED!=='true')continue;
   const node=rebindProductionItem(doc,batch,ready),references:BoundReference[]=[];
   if(node.kind==='storyboard'||node.kind==='clip')validateSceneSpecSheets(doc,node.id);
   if(item.kind==='image')await templateFor(node.kind,current(node).content.imageMode);
   const deps=(item.kind==='video'||node.kind==='storyboard')?approvedReferenceNodes(doc,node):Object.keys(current(node).dependencies).map(id=>getNode(doc,id));
   for(const dep of deps){if(dep.approvedVersion!==dep.currentVersion)throw new StudioError(409,'Production sources need review');const assetId=current(dep).content.assetId;if(!assetId)continue;const roles:Record<string,BoundReference['role']>={'character-face':'face','character-outfit':'outfit','character-sheet':'character-sheet',prop:'prop',location:'location',storyboard:'storyboard'};const role=roles[dep.kind];if(!role)continue;const media=await resolveImage(parent.userId,parent.projectId,assetId);references.push({assetId,nodeId:dep.id,version:dep.currentVersion,role,sha256:media.sha256})}
   if(node.kind==='character-sheet')references.sort((a,b)=>(a.role==='face'?-1:1)-(b.role==='face'?-1:1));if(references.length>(item.kind==='video'?9:8))throw new StudioError(400,'Too many production reference images');
   const input={...(child.input as object),nodeVersion:node.currentVersion,kind:node.kind,imageMode:current(node).content.imageMode,dependencies:current(node).dependencies,instructions:JSON.stringify({item:current(node).content,dependencies:Object.keys(current(node).dependencies).map(id=>({kind:getNode(doc,id).kind,content:current(getNode(doc,id)).content}))}),references,...(item.kind==='video'?{duration:item.duration,aspectRatio:'9:16',speechRequested:false}:{})};
   await tx.update(studioTasks).set({state:'queued',input,updatedAt:new Date()}).where(eq(studioTasks.id,child.id));item.state='ready';
  }
  if(decision.ready.length)await tx.update(studioProjects).set({document:doc,revision:state.revision+1,updatedAt:new Date()}).where(eq(studioProjects.projectId,parent.projectId));
  await tx.update(studioTasks).set({output:batch,updatedAt:new Date()}).where(eq(studioTasks.id,parent.id));
 });
}
// Cancellation never erases submitted jobs or refunds uncertain provider work.
export async function cancelProduction(input:{projectId:string;userId:string;taskId:string}){
 const cancelled=await db.transaction(async tx=>{await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,input.projectId),eq(projects.userId,input.userId))).for('update');const [p]=await tx.select().from(studioTasks).where(and(eq(studioTasks.id,input.taskId),eq(studioTasks.projectId,input.projectId),eq(studioTasks.userId,input.userId))).for('update');if(!p||p.kind!=='production')throw new StudioError(404,'Production not found');const b=p.output as ProductionBatch;const children=await tx.select().from(studioTasks).where(eq(studioTasks.projectId,input.projectId)).for('update');const safe=children.filter(t=>b.items.some(i=>i.taskId===t.id)&&['waiting-dependencies','queued','cancelled'].includes(t.state));for(const t of safe)await tx.update(studioTasks).set({state:'cancelled',updatedAt:new Date()}).where(eq(studioTasks.id,t.id));await tx.update(studioTasks).set({state:'cancelled',updatedAt:new Date()}).where(eq(studioTasks.id,p.id));return safe});
 for(const child of cancelled){const billing=(child.input as any).billing;await settleReservedCredits({userId:child.userId,projectId:child.projectId,reservationKey:billing.reservationKey,chargeAmount:0,kind:'studio_refund',description:'Unused production item cancelled',idempotencyKey:`studio-settle:${child.id}`})}return {cancelled:true};
}
