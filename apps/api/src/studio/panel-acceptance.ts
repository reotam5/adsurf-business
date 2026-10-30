import{and,eq}from'drizzle-orm';import{db}from'../db/index.js';import{projects,studioProjects,studioTasks}from'../db/schema.js';
import{createHash}from'node:crypto';
import{reserveCreditsInTransaction}from'../credit-reservations.js';import{getStudioPriceCard}from'./pricing.js';import{verifyPanelRepairQuote,quotePanelRepair,type PanelQuoteRequest}from'./panel-quote.js';import{validateProductionPreflight}from'./production-preflight.js';import{resolveProjectImage}from'./media.js';
export const panelSourceHash=(refs:any[])=>createHash('sha256').update(JSON.stringify(refs.map(r=>({assetId:r.assetId,nodeId:r.nodeId,version:r.version,role:r.role,sha256:r.sha256})))).digest('hex');
// Developer-only until a trusted pixel-review workflow writes this server record.
// There is intentionally no public endpoint to upload arbitrary "passed" claims.
async function sourceRecord(tx:any,userId:string,projectId:string,sourceTaskId:string,revision:number){
 const[p]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,projectId),eq(projects.userId,userId))).for('update');if(!p)throw Error('Project not found');
 const[state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,projectId)).for('update');if(!state||state.revision!==revision)throw Error('Project changed');
 const[t]=await tx.select().from(studioTasks).where(and(eq(studioTasks.id,sourceTaskId),eq(studioTasks.projectId,projectId),eq(studioTasks.userId,userId))).for('update');const review=t?.output?.inspectedPanelManifest;
 if(!review||review.provenance!=='developer-pixel-inspection-v1'||!review.viewInstructions||!review.inspectedAt||t.input.kind!=='prop')throw Error('Server pixel-review manifest missing');
 validateProductionPreflight(state.document,t.input,[]);
 if(review.nodeVersion!==t.input.nodeVersion||review.manifest.sourceHash!==panelSourceHash(t.input.references))throw Error('Panel inspection source binding changed');
 if(!Array.isArray(review.manifest.slots)||review.manifest.slots.length!==6||new Set(review.manifest.slots.map((s:any)=>s.id)).size!==6||review.manifest.slots.some((s:any)=>s.state==='passed'&&(!s.assetId||!s.sha256)))throw Error('Incomplete inspected panel manifest');
 for(const slot of review.manifest.slots.filter((s:any)=>s.state==='passed')){const a=await resolveProjectImage(userId,projectId,slot.assetId);if(a.sha256!==slot.sha256)throw Error('Frozen panel pixels changed')}
 for(const r of t.input.references??[]){const a=await resolveProjectImage(userId,projectId,r.assetId);if(a.sha256!==r.sha256)throw Error('Original source bytes changed')}
 return{task:t,review};
}
export async function quoteInspectedPanel(input:{userId:string;projectId:string;sourceTaskId:string;revision:number;slotId:string;requestId:string}){
 if(process.env.NODE_ENV!=='development'||process.env.STUDIO_PANEL_REPAIR_ENABLED!=='true')throw Error('Panel validation disabled');
 return db.transaction(async tx=>{const{task,review}=await sourceRecord(tx,input.userId,input.projectId,input.sourceTaskId,input.revision);const r:PanelQuoteRequest={...input,nodeId:task.input.nodeId,viewInstructions:review.viewInstructions[input.slotId],manifest:review.manifest};return quotePanelRepair(r,getStudioPriceCard(),process.env.STUDIO_QUOTE_SECRET??'')});
}
export async function acceptInspectedPanel(input:{userId:string;projectId:string;sourceTaskId:string;revision:number;slotId:string;requestId:string;quoteToken:string}){
 if(process.env.NODE_ENV!=='development'||process.env.STUDIO_PANEL_REPAIR_ENABLED!=='true'||process.env.STUDIO_IMAGE_ENABLED!=='true')throw Error('Panel validation disabled');
 return db.transaction(async tx=>{const{task,review}=await sourceRecord(tx,input.userId,input.projectId,input.sourceTaskId,input.revision);
 const[old]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,input.projectId),eq(studioTasks.requestId,input.requestId)));if(old){if((old.input as any)?.panelRepair?.sourceTaskId!==input.sourceTaskId||(old.input as any)?.panelRepair?.scope?.slotId!==input.slotId)throw Error('Request collision');return{taskId:old.id}}
 if(typeof review.viewInstructions[input.slotId]!=='string'||!review.viewInstructions[input.slotId].trim())throw Error('Panel-specific instructions missing');
 const{quote,scope}=verifyPanelRepairQuote({...input,nodeId:task.input.nodeId,viewInstructions:review.viewInstructions[input.slotId],manifest:review.manifest},input.quoteToken,getStudioPriceCard(),process.env.STUDIO_QUOTE_SECRET??'');
 const reservationKey=`studio:${input.projectId}:${input.requestId}`;const reserved=await reserveCreditsInTransaction(tx,{userId:input.userId,projectId:input.projectId,amount:quote.appCredits,kind:'studio_reserve',description:'Inspected single-panel repair reservation',idempotencyKey:reservationKey});if(!reserved.ok)throw Error('Insufficient credits');
 const[created]=await tx.insert(studioTasks).values({projectId:input.projectId,userId:input.userId,requestId:input.requestId,baseRevision:input.revision,kind:'image',input:{...task.input,billing:{quote,reservationKey},panelRepair:{sourceTaskId:input.sourceTaskId,bindingHash:quote.messageHash,scope,manifest:review.manifest,viewInstructions:review.viewInstructions[input.slotId]}}}).returning();return{taskId:created.id};
 });
}
