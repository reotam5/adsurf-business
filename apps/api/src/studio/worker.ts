import{runPanelTask}from'./panel-task.js';
import {runCreativeStories} from "./creative-runner.js";
import {withPaidTask} from "./test-budget.js";
import {advanceProduction} from "./production-execution.js";
import "../env.js";
import {resolveProjectImage} from "./media.js";
import {readProductLink} from "./product-link.js";
import {settleStudioTask} from "./billing.js";
import {runVideoTask} from "./video-jobs.js";
import {runImageTask} from "./image-jobs.js";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioTasks,studioProjects } from "../db/schema.js";
import { getManagedSecret } from "../admin-secrets.js";
import { KieStudioAssistant } from "./assistant.js";
import { emptyStudio,type StudioDocument } from "./domain.js";
// Dedicated worker, not imported by legacy worker. The deployment switch remains
// off until a new case-specific AI test budget is approved. No silent retries.
async function tick(){
 if(process.env.STUDIO_AI_ENABLED!=="true")return;
 const batches=await db.select().from(studioTasks).where(and(eq(studioTasks.kind,'production'),eq(studioTasks.state,'active'))).limit(20);
 for(const batch of batches){try{await advanceProduction(batch)}catch(e:any){await db.update(studioTasks).set({state:'paused',error:String(e.message??e).slice(0,800),updatedAt:new Date()}).where(eq(studioTasks.id,batch.id))}}
 // An interrupted provider call is not retried. Recover stale executions as
 // explicit review states before taking new work.
 const cutoff=new Date(Date.now()-10*60*1000);
 await db.update(studioTasks).set({state:"reconciliation-required",error:"Worker was interrupted. Verify provider activity before retrying.",updatedAt:new Date()}).where(and(inArray(studioTasks.state,["running","submitting"]),lt(studioTasks.updatedAt,cutoff)));
 const task=await db.transaction(async tx=>{
  const [task]=await tx.select().from(studioTasks).where(and(inArray(studioTasks.kind,["assistant",...(process.env.STUDIO_IMAGE_ENABLED==="true"?["image"]:[]),...(process.env.STUDIO_VIDEO_ENABLED==="true"?["video"]:[])]),inArray(studioTasks.state,["queued","authored","generating"]))).orderBy(studioTasks.createdAt).limit(1).for("update",{skipLocked:true});
  if(!task)return null;
  await tx.update(studioTasks).set({state:"running",updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return task;
 });
 if(!task)return;
 try{
  if(task.kind==="video"){await withPaidTask(task,()=>runVideoTask(task));return}
  if(task.kind==="image"){if((task.input as any)?.panelRepair){if(process.env.STUDIO_PANEL_REPAIR_ENABLED!=="true")throw Error("Panel repair integration disabled");await runPanelTask(task)}else await withPaidTask(task,()=>runImageTask(task));return}
  if(task.kind!=="assistant")throw new Error("Unsupported studio task");
  const approved=(task.input as any)?.billing?.quote;if(approved?.model!==(process.env.KIE_TEXT_MODEL??'claude-sonnet-5'))throw new Error('Approved chat model changed');
  const key=await getManagedSecret("kie-api-key");if(!key)throw new Error("AI connection is not configured");
  const input=task.input as any;
  const assistant=new KieStudioAssistant(key,process.env.KIE_TEXT_MODEL??"claude-sonnet-5");
  const images=await Promise.all((input.imageBindings??[]).map(async(binding:any)=>{const image=await resolveProjectImage(task.userId,task.projectId,binding.assetId);if(image.sha256!==binding.sha256)throw new Error("Source image changed; reconciliation required");return {assetId:binding.assetId,url:image.url}}));
  const productEvidence=await readProductLink(input.message);
  const result=await withPaidTask(task,()=>input.creativeOrchestration?runCreativeStories(task,key,{...input,images,productEvidence}):assistant.respond({...input,images,productEvidence}));
  await settleStudioTask(task,result.providerCredits);
  await db.transaction(async tx=>{
   // Serializes with all manual edits without locking while the provider runs.
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,task.projectId)).for("update");
   const doc=structuredClone(state?.document??emptyStudio()) as StudioDocument;
   if(!doc.messages.length&&input.document?.messages?.length)doc.messages=structuredClone(input.document.messages);
   const now=new Date().toISOString();
   doc.messages.push({id:task.requestId,role:"user",text:String(input.message),createdAt:now,assetIds:(input.imageBindings??[]).map((b:any)=>b.assetId)},{id:task.id,role:"assistant",text:result.result.message,createdAt:now,proposals:result.result.proposals,productionPlan:result.result.productionPlan,creationActions:result.result.creationActions,editorSessionActions:result.result.editorSessionActions,baseRevision:task.baseRevision,sourceVersions:Object.fromEntries((input.document?.nodes??[]).map((n:any)=>[n.id,n.currentVersion]))});
   const revision=(state?.revision??0)+1;
   await tx.insert(studioProjects).values({projectId:task.projectId,revision,document:doc}).onConflictDoUpdate({target:studioProjects.projectId,set:{revision,document:doc,updatedAt:new Date()}});
   await tx.update(studioTasks).set({state:"complete",output:{...result.result,...("creativeReview" in result?{creativeReview:result.creativeReview,qualityPassed:(result as any).qualityPassed,steps:(result as any).steps}:{})},providerCredits:String(result.providerCredits),updatedAt:new Date()}).where(and(eq(studioTasks.id,task.id),eq(studioTasks.state,"running")));
  });
 }catch(e:any){await db.update(studioTasks).set({state:"reconciliation-required",error:String(e.message??e).slice(0,800),updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}
}
while(true){try{await tick()}catch(e){console.error("Studio worker failure",e)}await new Promise(r=>setTimeout(r,10000))}
