import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {current,getNode,saveNode,staleReasons,StudioError,type StudioDocument} from './domain.js';
const key=z.string().min(1).max(100);
export const productionPlanSchema=z.object({storyId:key,storyVersion:z.number().int().positive(),materials:z.array(z.object({key,kind:z.enum(['character-face','character-outfit','character-sheet','prop','location','storyboard','clip']),title:z.string().min(1).max(240),description:z.string().min(1).max(16000),purpose:z.string().min(1).max(1000),dependsOn:z.array(key).max(100),existingNodeId:key.optional(),baseReferenceNodeId:key.optional(),baseReferenceKey:key.optional(),imageMode:z.enum(['base-image','reference-sheet']).optional()}).strict()).min(1).max(100)}).strict();
export type ProductionPlan=z.infer<typeof productionPlanSchema>;
// Pure validation/planning. No approval, mutation, task enqueue, provider call or spend.
export function validateProductionPlan(doc:StudioDocument,raw:unknown){
 const plan=productionPlanSchema.parse(raw),story=getNode(doc,plan.storyId);
 if(story.kind!=='story'||story.currentVersion!==plan.storyVersion||story.approvedVersion!==plan.storyVersion||staleReasons(doc,story).length)throw new StudioError(409,'Choose an approved current story version');
 const byKey=new Map(plan.materials.map(m=>[m.key,m]));if(byKey.size!==plan.materials.length)throw new StudioError(400,'Production material keys must be unique');
 const visited=new Set<string>(),visiting=new Set<string>(),order:string[]=[];
 const visit=(id:string)=>{if(visiting.has(id))throw new StudioError(400,'Production plan contains a cycle');if(visited.has(id))return;const m=byKey.get(id);if(!m)throw new StudioError(400,'Production dependency is missing');visiting.add(id);for(const dep of m.dependsOn)visit(dep);visiting.delete(id);visited.add(id);order.push(id)};
 for(const m of plan.materials){if(new Set(m.dependsOn).size!==m.dependsOn.length)throw new StudioError(400,'Duplicate production dependency');visit(m.key);if(m.existingNodeId){const n=getNode(doc,m.existingNodeId);if(n.kind!==m.kind||n.approvedVersion!==n.currentVersion||staleReasons(doc,n).length||!current(n).content.assetId&&!current(n).content.generationId)throw new StudioError(409,'Existing material must be approved current media')}
  if(m.kind==='character-sheet'){const kinds=m.dependsOn.map(k=>byKey.get(k)?.kind);if(kinds.length!==2||kinds[0]!=='character-face'||kinds[1]!=='character-outfit')throw new StudioError(400,'Character sheet needs face then outfit')}
  if(m.imageMode&&!['prop','location'].includes(m.kind))throw new StudioError(400,'Image mode only applies to props and locations');
  if(m.baseReferenceKey&&!m.dependsOn.includes(m.baseReferenceKey))throw new StudioError(400,'Base reference must be a dependency');
  if(['prop','location'].includes(m.kind)&&m.imageMode!=='base-image'&&!m.existingNodeId&&!m.baseReferenceNodeId&&!m.baseReferenceKey)throw new StudioError(400,'Reference sheet needs a base image or a planned base-image dependency');
  if(m.baseReferenceKey){const ref=byKey.get(m.baseReferenceKey);if(!ref||ref.kind!==m.kind||ref.imageMode!=='base-image')throw new StudioError(400,'Sheet base must be a same-kind base image')}
  if(m.kind==='clip'&&!m.dependsOn.some(k=>byKey.get(k)?.kind==='storyboard'))throw new StudioError(400,'Scene video needs a storyboard');
  if(m.baseReferenceNodeId){const n=getNode(doc,m.baseReferenceNodeId);if(n.approvedVersion!==n.currentVersion||staleReasons(doc,n).length||!current(n).content.assetId)throw new StudioError(409,'Base reference needs approved current image')}
 }
 // Base images are only preparation. Every inventoried prop/location must have
 // its own same-kind sheet, and scene dependencies must bind sheets, not photos.
 for(const m of plan.materials){
  if((m.kind==='prop'||m.kind==='location')&&m.imageMode==='base-image'&&!plan.materials.some(sheet=>sheet.kind===m.kind&&sheet.imageMode==='reference-sheet'&&sheet.baseReferenceKey===m.key))throw new StudioError(400,'Every prop/location base needs its own individual spec sheet');
  if(m.kind==='storyboard'||m.kind==='clip')for(const dep of m.dependsOn){const ref=byKey.get(dep)!;if((ref.kind==='prop'||ref.kind==='location')&&ref.imageMode!=='reference-sheet')throw new StudioError(400,'Scene dependencies must bind individual spec sheets, not base images')}
 }
 // Stable hash binds complete selected story and inventory, independent of JSON object key ordering.
 const normalized={storyId:plan.storyId,storyVersion:plan.storyVersion,materials:plan.materials.map(m=>({key:m.key,kind:m.kind,title:m.title,description:m.description,purpose:m.purpose,dependsOn:m.dependsOn,existingNodeId:m.existingNodeId??null,baseReferenceNodeId:m.baseReferenceNodeId??null,baseReferenceKey:m.baseReferenceKey??null,imageMode:m.imageMode??null}))};
 return {plan,order,hash:createHash('sha256').update(JSON.stringify(normalized)).digest('hex')};
}
export function readyProductionMaterials(plan:ProductionPlan,states:Record<string,'planned'|'running'|'review'|'approved'|'failed'|'reconcile'>){
 return plan.materials.filter(m=>states[m.key]==='planned'&&m.dependsOn.every(id=>states[id]==='approved'));
}

export function acceptProductionPlan(doc:StudioDocument,raw:unknown,options:{id?:string;hash?:string}={}){
 const {plan,order,hash}=validateProductionPlan(doc,raw);if(options.hash&&options.hash!==hash)throw new StudioError(409,'Production plan changed');
 const prior=doc.productionPlans?.find(p=>p.hash===hash);if(prior)return prior;
 // Prepare the complete graph on a copy. A later validation failure cannot leave partial inventory.
 const copy=structuredClone(doc),bindings:Record<string,string>={},baselineVersions:Record<string,number>={[plan.storyId]:plan.storyVersion};
 for(const key of order){const material=plan.materials.find(m=>m.key===key)!;if(material.existingNodeId){bindings[key]=material.existingNodeId;baselineVersions[material.existingNodeId]=getNode(copy,material.existingNodeId).currentVersion;continue}
  const deps=[plan.storyId,...material.dependsOn.map(k=>bindings[k]),...(material.baseReferenceNodeId?[material.baseReferenceNodeId]:[])];
  if(material.baseReferenceNodeId)baselineVersions[material.baseReferenceNodeId]=getNode(copy,material.baseReferenceNodeId).currentVersion;
  const n=saveNode(copy,{kind:material.kind,content:{title:material.title,description:material.description,prompt:'',...(material.imageMode?{imageMode:material.imageMode}:{})},dependencyIds:[...new Set(deps)],origin:'assistant'});bindings[key]=n.id;
 }
 const accepted={id:options.id??randomUUID(),hash,storyId:plan.storyId,storyVersion:plan.storyVersion,plan,bindings,baselineVersions,createdAt:new Date().toISOString()};copy.productionPlans=[...(copy.productionPlans??[]),accepted];Object.assign(doc,copy);return accepted;
}

export function inspectAcceptedProduction(doc:StudioDocument,planId:string){
 const accepted=doc.productionPlans?.find(p=>p.id===planId);if(!accepted)throw new StudioError(404,'Production plan not found');
 const story=getNode(doc,accepted.storyId);if(story.currentVersion!==accepted.storyVersion||story.approvedVersion!==accepted.storyVersion||staleReasons(doc,story).length)return {paused:true,reason:'Selected story changed',ready:[],review:[]};
 for(const [id,version]of Object.entries(accepted.baselineVersions)){const node=getNode(doc,id);if(node.currentVersion!==version||node.approvedVersion!==version||staleReasons(doc,node).length)return {paused:true,reason:'Reused source changed',ready:[],review:[]}}
 const review:string[]=[],ready:string[]=[];
 for(const m of accepted.plan.materials){const node=getNode(doc,accepted.bindings[m.key]);if(node.approvedVersion===node.currentVersion&&!staleReasons(doc,node).length)continue;
  if(current(node).content.assetId||current(node).content.generationId){review.push(m.key);continue}
  const dependenciesReady=m.dependsOn.every(k=>{const dep=getNode(doc,accepted.bindings[k]);return dep.approvedVersion===dep.currentVersion&&!staleReasons(doc,dep).length});if(dependenciesReady)ready.push(m.key);
 }
 // Readiness is not authority to enqueue or spend. Scheduler must bind current approved dependency versions atomically with its accepted budget reservation.
 return {paused:false,reason:null,ready,review};
}
