import {createHash} from 'node:crypto';
import {current,getNode,saveNode,staleReasons,StudioError,type StudioDocument} from './domain.js';
import {productionSnapshot,type ProductionBudget} from './production-budget.js';
export type BatchItem={key:string;nodeId:string;version:number;preparedVersion?:number;kind:'image'|'video';duration?:number;assetQuality?:{maxRepairs:1;reviewMaxProviderCredits:number};providerCreditCap:number;appCredits:number;state:'waiting'|'ready'|'running'|'review'|'approved'|'failed'|'reconcile';taskId?:string;resultVersion?:number;error?:string};
export type ProductionBatch={id:string;planId:string;planHash:string;snapshotHash:string;requestId:string;reservationKey:string;reusedVersions?:Record<string,number>;approvedBudget:ProductionBudget;items:BatchItem[];state:'active'|'paused'|'complete';reason?:string;createdAt:string};
// Call only after verified customer scope plus atomic credit reservation. This function never grants either.
export function makeProductionBatch(doc:StudioDocument,quote:ProductionBudget,reservationKey:string):ProductionBatch{
 if(!reservationKey)throw new StudioError(400,'Production reservation required');const {accepted,hash}=productionSnapshot(doc,quote.planId);if(hash!==quote.snapshotHash||accepted.hash!==quote.planHash)throw new StudioError(409,'Production scope changed');
 return {id:quote.requestId,requestId:quote.requestId,planId:quote.planId,planHash:quote.planHash,snapshotHash:quote.snapshotHash,reservationKey,reusedVersions:Object.fromEntries(Object.values(accepted.bindings).filter(id=>!quote.items.some(i=>i.nodeId===id)&&getNode(doc,id).approvedVersion===getNode(doc,id).currentVersion).map(id=>[id,getNode(doc,id).currentVersion])),approvedBudget:structuredClone(quote),items:quote.items.map(i=>({...i,state:'waiting'})),state:'active',createdAt:new Date().toISOString()};
}
export function productionTaskRequestId(batchId:string,key:string){const h=createHash('sha256').update(`${batchId}:${key}`).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`}
// Read-only scheduling decision. No mutation, tasks, billing, approval, or provider calls.
export function productionSchedule(doc:StudioDocument,batch:ProductionBatch,tasks:{id:string;requestId:string;state:string;output?:any}[],concurrency=2){
 const plan=doc.productionPlans?.find(p=>p.id===batch.planId);if(!plan||plan.hash!==batch.planHash)return {paused:true,reason:'Production inventory changed',ready:[]};
 const story=getNode(doc,plan.storyId);if(story.currentVersion!==plan.storyVersion||story.approvedVersion!==plan.storyVersion||staleReasons(doc,story).length)return {paused:true,reason:'Selected story changed',ready:[]};
 for(const [id,v]of Object.entries({...plan.baselineVersions,...batch.reusedVersions})){const n=getNode(doc,id);if(n.currentVersion!==v||n.approvedVersion!==v||staleReasons(doc,n).length)return {paused:true,reason:'Reused source changed',ready:[]}}
 let running=0;const byKey=new Map(batch.items.map(i=>[i.key,i]));const ready:{key:string;nodeId:string;requestId:string;dependencyVersions:Record<string,number>}[]=[];
 for(const item of batch.items){const node=getNode(doc,item.nodeId),task=tasks.find(t=>t.requestId===productionTaskRequestId(batch.id,item.key));
  if(task&&task.state!=='waiting-dependencies'){if(task.state==='complete'&&(node.currentVersion!==item.version+1||current(node).origin!=='generation'||current(node).content.assetId!==task.output?.assetId))return {paused:true,reason:'Generated production item changed',ready:[]};if(['queued','running','authored','submitting','generating'].includes(task.state))running++;if(['failed','review-required','reconciliation-required'].includes(task.state))return {paused:true,reason:'Provider submission needs reconciliation',ready:[]};continue}
  // No new provider request if the authorized item was changed by a person or another plan.
  if(node.currentVersion!==item.version)return {paused:true,reason:'Planned item changed before generation',ready:[]};
  const material=plan.plan.materials.find(m=>m.key===item.key)!;const dependencies:Record<string,number>={[plan.storyId]:plan.storyVersion};let eligible=true;
  for(const depKey of material.dependsOn){const dep=getNode(doc,plan.bindings[depKey]),depItem=byKey.get(depKey),depTask=depItem?tasks.find(t=>t.requestId===productionTaskRequestId(batch.id,depKey)):undefined;
   if(dep.approvedVersion!==dep.currentVersion||staleReasons(doc,dep).length){eligible=false;break}
   // A dependency changed only by this batch's completed generation may advance. Never substitute an unrelated revision.
   if(depItem&&(!depTask||depTask.state!=='complete'||dep.currentVersion!==depItem.version+1||current(dep).origin!=='generation'||current(dep).content.assetId!==depTask.output?.assetId)){eligible=false;break}
   dependencies[dep.id]=dep.currentVersion;
  }
  if(material.baseReferenceNodeId)dependencies[material.baseReferenceNodeId]=getNode(doc,material.baseReferenceNodeId).currentVersion;
  if(eligible)ready.push({key:item.key,nodeId:item.nodeId,requestId:productionTaskRequestId(batch.id,item.key),dependencyVersions:dependencies});
 }
 return {paused:false,reason:null,ready:ready.slice(0,Math.max(0,Math.min(4,concurrency)-running))};
}

export function rebindProductionItem(doc:StudioDocument,batch:ProductionBatch,ready:{key:string;dependencyVersions:Record<string,number>}){
 const item=batch.items.find(i=>i.key===ready.key);if(!item)throw new StudioError(404,'Production item missing');const node=getNode(doc,item.nodeId);
 if(node.currentVersion!==item.version||current(node).origin!=='assistant')throw new StudioError(409,'Planned item changed');
 const prior=current(node);if(Object.keys(prior.dependencies).sort().join()!==Object.keys(ready.dependencyVersions).sort().join())throw new StudioError(409,'Production dependencies changed');
 // The caller must derive this decision under the project lock using productionSchedule.
 if(Object.entries(ready.dependencyVersions).some(([id,v])=>getNode(doc,id).currentVersion!==v))throw new StudioError(409,'Dependency changed');
 if(Object.entries(ready.dependencyVersions).some(([id,v])=>prior.dependencies[id]!==v)){
  const revised=saveNode(doc,{id:node.id,kind:node.kind,content:structuredClone(prior.content),dependencyIds:Object.keys(ready.dependencyVersions),origin:'assistant'});item.version=revised.currentVersion;item.preparedVersion=revised.currentVersion;
 }
 return getNode(doc,item.nodeId);
}
