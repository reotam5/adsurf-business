import{runDevelopmentAssetQuality,AssetQualityPending}from'./asset-quality-runner.js';
import{validateLocationGrid}from'./location-sheet-layout.js';
import{fetchProviderOutput}from'./media.js';
import {validateProductionPreflight} from './production-preflight.js';
import {settleTestCall} from "./test-budget.js";
import {recordGenerationResult} from "./journey.js";
import {settleStudioTask} from "./billing.js";
import {and,eq} from 'drizzle-orm';
import {db} from '../db/index.js';
import {studioTasks,studioProjects} from '../db/schema.js';
import {getManagedSecret} from '../admin-secrets.js';
import {type StudioDocument,current,getNode,staleReasons,saveNode} from './domain.js';
import {authorGenerationPrompt,executeAuthoredImage,type BoundReference,type AuthoredPrompt} from './prompt-pipeline.js';
import {KiePromptAuthor,KieImageGenerator,queryKieTask} from './kie-provider.js';
import {resolveProjectImage,ingestStudioImage} from './media.js';
import {templateFor} from './templates.js';
export async function runImageTask(task:typeof studioTasks.$inferSelect){
 if(process.env.STUDIO_IMAGE_ENABLED!=='true')throw new Error('Image generation disabled');
 const input=task.input as any;const quoted=(task.input as any)?.billing?.quote;if(quoted?.model!=='nano-banana-pro'||quoted?.promptAuthorModel!==(process.env.KIE_TEXT_MODEL??'claude-sonnet-5'))throw new Error('Approved generation model changed');const key=await getManagedSecret('kie-api-key');if(!key)throw new Error('AI provider not configured');
 const checkpoint=(task.output??{}) as {artifact?:AuthoredPrompt;providerTaskId?:string;assetId?:string;authorCredits?:number;assetQuality?:any};
 if(Date.now()-task.createdAt.getTime()>60*60*1000)throw new Error('Provider task exceeded one hour. Reconcile existing task before starting another.');
 const refs=input.references as BoundReference[];
 const resolve=(r:BoundReference)=>resolveProjectImage(task.userId,task.projectId,r.assetId);
 const preflight=async()=>{const[state]=await db.select().from(studioProjects).where(eq(studioProjects.projectId,task.projectId));if(!state)throw new Error('Production document missing');const parents=input.productionId?await db.select({state:studioTasks.state,output:studioTasks.output}).from(studioTasks).where(and(eq(studioTasks.projectId,task.projectId),eq(studioTasks.kind,'production'))):[];validateProductionPreflight(state.document as StudioDocument,input,parents)};
 if(!checkpoint.artifact){
  await preflight();
  const template=await templateFor(input.kind,input.imageMode);
  const artifact=await authorGenerationPrompt({templateId:template.id,templateVersion:template.version,templateText:template.text,instructions:input.instructions,references:refs,aspectRatio:input.kind==="storyboard"?"9:16":"16:9"},new KiePromptAuthor(key,process.env.KIE_TEXT_MODEL??'claude-sonnet-5',fetch,async credits=>{checkpoint.authorCredits=credits;await db.update(studioTasks).set({output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}),resolve);
  checkpoint.artifact=artifact;await db.update(studioTasks).set({output:checkpoint,state:'authored',updatedAt:new Date()}).where(eq(studioTasks.id,task.id));
 }
 if(!checkpoint.providerTaskId){
  await preflight();
  // Persist the uncertain boundary BEFORE network submission. If the process dies,
  // an operator must reconcile; do not create a duplicate paid job automatically.
  await db.update(studioTasks).set({state:'submitting',output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id));
  const result=await executeAuthoredImage(checkpoint.artifact,refs,new KieImageGenerator(key),resolve,task.requestId,input.kind==="storyboard"?"9:16":"16:9");
  checkpoint.providerTaskId=result.taskId;await db.update(studioTasks).set({state:'generating',output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return;
 }
 let status;try{status=await queryKieTask(key,checkpoint.providerTaskId)}catch{await db.update(studioTasks).set({state:'generating',error:'Temporary provider status error. Existing job retained, not resubmitted.',updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
 if(status.state==='fail'){await settleTestCall(process.env.NODE_ENV==='development'?`${task.id}:image`:null,status.credits);await settleStudioTask(task,(checkpoint.authorCredits??NaN)+status.credits);throw new Error(status.error||'Image generation failed')};
 if(status.state!=='success'){await db.update(studioTasks).set({state:'generating',updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
 await settleTestCall(process.env.NODE_ENV==='development'?`${task.id}:image`:null,status.credits);
 if(!status.urls.length)throw new Error('Successful image task returned no output');
 if(!checkpoint.assetId){const asset=await ingestStudioImage(task.userId,task.projectId,status.urls[0]);checkpoint.assetId=asset.id;await db.update(studioTasks).set({output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}
 let totalCredits=(checkpoint.authorCredits??NaN)+status.credits;
 if(quoted.assetQuality){
  try{const quality=await runDevelopmentAssetQuality(task,key,{normal:true,checkpoint});
   const repairCredits=Object.values(quality.repairCheckpoints??{}).reduce((n:number,c:any)=>n+Number(c.authorCredits??0)+Number(c.imageCredits??0),0);
   totalCredits+=Number(quality.reviewCredits??0)+repairCredits;
   if(quality.phase!=='ready-for-owner-review'){await settleStudioTask(task,totalCredits);await db.update(studioTasks).set({state:'review-required',output:{...checkpoint,qualityState:'quality-blocked',note:'Asset quality checks did not pass within the approved repair limit. Results preserved, not applied.'},providerCredits:String(totalCredits),updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
   checkpoint.assetId=quality.candidateId;checkpoint.artifact=quality.repairCheckpoints?.['asset-repair-1']?.artifact??checkpoint.artifact;
  }catch(e){if(e instanceof AssetQualityPending){await db.update(studioTasks).set({state:'generating',output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}throw e}
 }
 await settleStudioTask(task,totalCredits);
 if(input.kind==='location'&&input.imageMode==='reference-sheet'){
  const candidate=await resolveProjectImage(task.userId,task.projectId,checkpoint.assetId!);const grid=await validateLocationGrid(await fetchProviderOutput(candidate.url,12*1024*1024));
  if(!grid.passed){await db.update(studioTasks).set({state:'review-required',output:{...checkpoint,qualityState:'quality-blocked',qualityEvidence:{code:'DETERMINISTIC_GRID_VETO',scores:grid.scores},note:'Location sheet failed equal-grid layout check. Output preserved in project media, not applied or approved.'},providerCredits:String(totalCredits),updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
 }
 await db.transaction(async tx=>{
  const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,task.projectId)).for('update');
  const doc=structuredClone(state.document) as StudioDocument;const node=getNode(doc,input.nodeId);
  if(staleReasons(doc,node).length||node.currentVersion!==input.nodeVersion||refs.some(r=>{const n=getNode(doc,r.nodeId);return n.currentVersion!==r.version||n.approvedVersion!==r.version&&r.nodeId!==node.id})){await tx.update(studioTasks).set({state:'review-required',output:{...checkpoint,note:'Source item changed while generating. Result is preserved in project assets.'},providerCredits:String(totalCredits),updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
  for(const [depId,depVersion] of Object.entries(input.dependencies??{}))if(getNode(doc,depId).currentVersion!==depVersion){await tx.update(studioTasks).set({state:'review-required',output:{...checkpoint,note:'Reference version changed. Generated image is preserved, not silently applied.'},providerCredits:String(totalCredits),updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return}
  saveNode(doc,{id:node.id,kind:node.kind,content:{...current(node).content,assetId:checkpoint.assetId,prompt:checkpoint.artifact!.prompt},dependencyIds:Object.keys(current(node).dependencies),origin:'generation'});
  recordGenerationResult(doc,{taskId:task.id,nodeId:node.id,kind:'image'});
  await tx.update(studioProjects).set({revision:state.revision+1,document:doc,updatedAt:new Date()}).where(eq(studioProjects.projectId,task.projectId));
  await tx.update(studioTasks).set({state:'complete',output:checkpoint,providerCredits:String(totalCredits),updatedAt:new Date()}).where(and(eq(studioTasks.id,task.id),eq(studioTasks.projectId,task.projectId)));
 });
}
