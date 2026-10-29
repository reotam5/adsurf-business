import "../env.js";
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
 // An interrupted provider call is not retried. Recover stale executions as
 // explicit review states before taking new work.
 const cutoff=new Date(Date.now()-10*60*1000);
 await db.update(studioTasks).set({state:"reconciliation-required",error:"Worker was interrupted. Verify provider activity before retrying.",updatedAt:new Date()}).where(and(inArray(studioTasks.state,["running","submitting"]),lt(studioTasks.updatedAt,cutoff)));
 const task=await db.transaction(async tx=>{
  const [task]=await tx.select().from(studioTasks).where(and(inArray(studioTasks.kind,["assistant","image","video"]),inArray(studioTasks.state,["queued","authored","generating"]))).orderBy(studioTasks.createdAt).limit(1).for("update",{skipLocked:true});
  if(!task)return null;
  await tx.update(studioTasks).set({state:"running",updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return task;
 });
 if(!task)return;
 try{
  if(task.kind==="video"){await runVideoTask(task);return}
  if(task.kind==="image"){await runImageTask(task);return}
  if(task.kind!=="assistant")throw new Error("Unsupported studio task");
  const key=await getManagedSecret("kie-api-key");if(!key)throw new Error("AI connection is not configured");
  const input=task.input as any;
  const assistant=new KieStudioAssistant(key,process.env.KIE_TEXT_MODEL??"deepseek-v4-1-flash");
  const result=await assistant.respond({...input,images:[]});
  await db.transaction(async tx=>{
   // Serializes with all manual edits without locking while the provider runs.
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,task.projectId)).for("update");
   const doc=structuredClone(state?.document??emptyStudio()) as StudioDocument;
   const now=new Date().toISOString();
   doc.messages.push({id:task.requestId,role:"user",text:String(input.message),createdAt:now},{id:task.id,role:"assistant",text:result.result.message,createdAt:now,proposals:result.result.proposals,baseRevision:task.baseRevision});
   const revision=(state?.revision??0)+1;
   await tx.insert(studioProjects).values({projectId:task.projectId,revision,document:doc}).onConflictDoUpdate({target:studioProjects.projectId,set:{revision,document:doc,updatedAt:new Date()}});
   await tx.update(studioTasks).set({state:"complete",output:result.result,providerCredits:String(result.providerCredits),updatedAt:new Date()}).where(and(eq(studioTasks.id,task.id),eq(studioTasks.state,"running")));
  });
 }catch(e:any){const [latest]=await db.select({state:studioTasks.state}).from(studioTasks).where(eq(studioTasks.id,task.id));await db.update(studioTasks).set({state:latest?.state==="submitting"?"reconciliation-required":"failed",error:String(e.message??e).slice(0,800),updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}
}
while(true){try{await tick()}catch(e){console.error("Studio worker failure",e)}await new Promise(r=>setTimeout(r,10000))}
