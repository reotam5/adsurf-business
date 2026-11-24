// No DB access, provider calls or paid runs. Actual registry and request path.
import assert from 'node:assert/strict';
import {AUDITED_MODEL_CONTRACTS} from '../src/node-studio/audited-model-contracts.js';
import {DECLARATIVE_OPERATIONS, VEO_RETRIEVAL_OPERATIONS, REGISTRATION_OPERATIONS} from '../src/node-studio/declarative-operation-contracts.js';
import {resultOnlyOperationIds,resultActionSettings} from '../src/node-studio/result-operation.js';
import {buildCapabilityRequest} from '../src/node-studio/capability-evaluator.js';
const operations=[...DECLARATIVE_OPERATIONS,...VEO_RETRIEVAL_OPERATIONS,...REGISTRATION_OPERATIONS];
const models=[...Object.entries(AUDITED_MODEL_CONTRACTS).map(([id,contract])=>({id,capabilities:{contract}})),...operations.map(o=>({id:o.id,capabilities:{contract:o.contract}}))];
const hidden=resultOnlyOperationIds(models);
assert.deepEqual([...hidden],['bytedance/seedance-2-5-draft']);
for(const o of operations)assert.equal(hidden.has(o.id),o.id==='bytedance/seedance-2-5-draft',`${o.id} discovery`);
// Future result-only declarations are handled with no model-ID branch.
assert.ok(resultOnlyOperationIds([{id:'source',capabilities:{contract:{...AUDITED_MODEL_CONTRACTS['bytedance/seedance-2-5'],resultActions:[{...AUDITED_MODEL_CONTRACTS['bytedance/seedance-2-5'].resultActions![0],operationModel:'future/upscale'}]}}}]).has('future/upscale'));
const action=AUDITED_MODEL_CONTRACTS['bytedance/seedance-2-5'].resultActions![0];
const operation=operations.find(o=>o.id===action.operationModel)!;
const source={assetId:'11111111-1111-4111-8111-111111111111',kind:'video',contentType:'video/mp4',sizeBytes:10,url:'https://example.invalid/video.mp4',lineage:{provider:'kie',model:'bytedance/seedance-2-5',providerModel:'bytedance/seedance-2-5',taskId:'draft-task',status:'succeeded',ageSeconds:10,request:{draft:true}}};
for(const format of [undefined,'mp4','mov'])for(const checker of [false,true]){
 const input={draft:true,nsfw_checker:checker,return_last_frame:true,...(format?{output_format:format}:{})};
 const before=JSON.stringify(input);
 const settings=resultActionSettings(operation.contract,action,input);
 const request=buildCapabilityRequest(operation.contract,{mode:'default',settings,roles:{source_video:[source]},prompt:''});
 assert.deepEqual(request,{model:action.operationModel,input:{draft_task_id:'draft-task',resolution:'1080p',output_format:format??'mp4',return_last_frame:true,nsfw_checker:checker}});
 assert.equal(JSON.stringify(input),before,'source request untouched');
}
// No broad default injection into evaluator: manual requests still need required format.
assert.throws(()=>buildCapabilityRequest(operation.contract,{mode:'default',settings:{resolution:'1080p'},roles:{source_video:[source]},prompt:''}),/required/);
// Every required settings binding must name a declared setting. Audit all modes.
let checked=0;
for(const o of operations)for(const request of [o.contract.request,...Object.values(o.contract.requestsByMode??{})].filter(Boolean))for(const b of request!.bindings){
 if(b.from?.startsWith('settings.')&&b.required){assert.ok(o.contract.settings.some(s=>s.key===b.from!.slice(9)),`${o.id} ${b.from}`);checked++;}
}
console.log(`PASS: result-only discovery, future model, MP4/MOV/default, boolean copying, source immutability; ${operations.length} operations, ${checked} required setting bindings audited`);

// Catalog import constructs a DB client but this read never connects to it.
process.env.DATABASE_URL ??= 'postgres://unused:unused@127.0.0.1:1/unused';
const {studioCatalog,studioModel}=await import('../src/node-studio/catalog.js');
const publicCatalog=studioCatalog();
assert.ok(publicCatalog.models.filter(m=>hidden.has(m.id)).every(m=>(m as any).creatable===false), 'result-only entries not creatable');
assert.ok(publicCatalog.models.find(m=>m.id===action.operationModel)?.capabilities.contract, 'client contract retained');
assert.ok(studioModel(action.operationModel)?.executable, 'operation execution lookup retained');
for(const id of ['grok-imagine/upscale','grok-imagine/extend','wan/2-7-videoedit','topaz/video-upscale'])assert.ok(publicCatalog.models.some(m=>m.id===id),`${id} standalone offering retained`);
console.log('PASS: actual public catalog discovery and server lookup');

const {modelCreatable}=await import('../../web/src/editor/model-discovery.js');
// Minimal document for i18n language metadata in this Node-only regression.
(globalThis as any).document ??= {documentElement:{lang:''}};
const {nodePortErrors}=await import('../../web/src/editor/model-ports.js');
const {capabilityContractFor,capabilityPreviewIssues}=await import('../../web/src/editor/capability-preview.js');
const clientModels=publicCatalog.models as any;
const converted={id:'converted',type:'studio',position:{x:0,y:0},data:{kind:'video',modelId:action.operationModel,parameters:{capabilityVersion:2,capabilityMode:'default',capabilitySettings:resultActionSettings(operation.contract,action,{}),capabilityInputs:{}}}};
assert.ok(capabilityContractFor(converted,clientModels),'converted-node client contract');
assert.deepEqual(nodePortErrors(converted,[],clientModels,[converted]),[],'converted-node port errors');
assert.deepEqual(capabilityPreviewIssues(converted,[converted],[],clientModels),[],'converted-node preview');
assert.ok(!clientModels.filter(modelCreatable).some((m:any)=>m.id===action.operationModel),'picker excludes action');
assert.ok(clientModels.find((m:any)=>m.id===action.operationModel).label,'converted-node label');
console.log('PASS: converted-node client contract, label and no blocking port/preview errors; discovery excludes operation');

const {connectionChoices,inputConnectionChoices}=await import('../../web/src/editor/connection-menu-plan.js');
for(const wire of ['image','video','audio','text'] as const)assert.ok(![...connectionChoices(wire,clientModels),...inputConnectionChoices(wire,clientModels)].some(c=>c.modelId===action.operationModel),'connection discovery excludes operation');
const memory=new Map<string,string>();
(globalThis as any).localStorage={getItem:(key:string)=>memory.get(key)??null,setItem:(key:string,value:string)=>memory.set(key,value)};
const {rememberNodeConfig,readNodeConfig}=await import('../../web/src/editor/last-node-config.js');
rememberNodeConfig('test',converted.data,clientModels);
assert.equal(readNodeConfig('test','video',clientModels).config,undefined,'operation not remembered for new-node creation');
memory.set('adsurf:last-node-config:v1:test:video',JSON.stringify({modelId:action.operationModel}));
assert.deepEqual(readNodeConfig('test','video',clientModels),{},'old remembered operation falls back to normal model default');
for(const o of operations.filter(o=>o.id!==action.operationModel))assert.ok(modelCreatable(clientModels.find((m:any)=>m.id===o.id)),`${o.id} remains discoverable`);
console.log('PASS: connection-create menus, remembered creation config and other 16 operations');

// Saved operation nodes do not include a resultAction selection on retry.
const {normalizeParameters}=await import('../src/node-studio/catalog.js');
for(const format of [undefined,'mp4','mov']) {
 const saved={capabilityVersion:2,capabilityMode:'default',capabilitySettings:{resolution:'1080p',...(format?{outputFormat:format}:{})},capabilityInputs:{}};
 const before=JSON.stringify(saved);
 const normalized=normalizeParameters(action.operationModel,'video',saved);
 const request=buildCapabilityRequest(operation.contract,{mode:'default',settings:normalized.capabilitySettings as Record<string,unknown>,roles:{source_video:[source]},prompt:''});
 assert.equal(request.input.output_format,format??'mp4','ordinary saved operation retry format');
 assert.equal(JSON.stringify(saved),before,'saved node untouched');
 assert.deepEqual(normalizeParameters(action.operationModel,'video',normalized),normalized,'quote/run normalization idempotence');
}
console.log('PASS: saved operation retry MP4/MOV/default, quote/run normalization and saved-data immutability');
