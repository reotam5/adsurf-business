import assert from 'node:assert/strict';
import {EntityProjectsAdapter} from '../../packages/opencut-core/src/platform/entity-projects-adapter.ts';
import {VedApiError} from '../../packages/opencut-core/src/platform/persistence-client.ts';
import {buildEmptyVedDocument,splitVedDocument} from '../../packages/opencut-core/src/platform/project-document.ts';
import {computeDocumentDelta,verifyFragmentCoverage,deriveStoredFragments,applyFragments,canonicalClone} from '../../packages/opencut-core/src/platform/history-fragments.ts';
import {EditorCore} from '../../packages/opencut-core/src/core/index.ts';
import {VedHistorySession} from '../../packages/opencut-core/src/platform/history-session.ts';
let document:any=buildEmptyVedDocument({id:'history-fixture'});const scene2=canonicalClone(document.scenes[0]);scene2.id='second-scene';scene2.isMain=false;scene2.tracks.main.id='second-main';document.scenes.push(scene2);let version=1,seq=0,cursor=0;let records:any[]=[];let failAfterCommit=false;
const puts:any[]=[];const settled=new Map<string,string>();
function envelope(){return {document:canonicalClone(document),version,editRevision:`fixture-${version}`,historyHead:records.at(-1)?.seq ?? 0,historyCursor:cursor,retainedFromSeq:records[0]?.seq ?? 0,canUndo:records.some(r=>r.seq===cursor),canRedo:records.some(r=>r.parent===cursor),resolvedMedia:{}};}
const fetchFn:typeof fetch=async(_url,init)=>{
 if(!init?.method || init.method==='GET')return Response.json(envelope());
 const body=JSON.parse(init.body as string);puts.push(canonicalClone(body));
 if(body.action && settled.has(body.action.actionId)){
  assert.equal(settled.get(body.action.actionId),JSON.stringify({document:body.document,action:body.action}));
  return Response.json({...envelope(),replayed:true});
 }
 assert.equal(body.expectedVersion,version);assert.equal(body.expectedHistoryHead,envelope().historyHead);
 if(body.ops){
  assert.equal(body.ops.length,1);const undo=body.ops[0].op==='document.undo';
  const entry=records.find(r=>undo?r.seq===cursor:r.parent===cursor);assert.ok(entry);
  document=applyFragments(document,undo?entry.before:entry.after);cursor=undo?entry.parent:entry.seq;version++;
  return Response.json(envelope());
 }
 const delta=computeDocumentDelta(document,body.document);
 if(!body.action && delta.length)return Response.json({error:{code:'history_action_required',message:'Logical action required'}},{status:400});
 if(body.action){
  assert.equal(verifyFragmentCoverage(body.action.afterFragments,body.document,delta),null);
  const fragments=deriveStoredFragments(document,body.document,body.action.afterFragments,delta);
  records=records.filter(r=>r.seq<=cursor);records.push({seq:++seq,parent:cursor,...fragments});cursor=seq;
  settled.set(body.action.actionId,JSON.stringify({document:body.document,action:body.action}));
 }
 document=canonicalClone(body.document);version++;
 if(failAfterCommit){failAfterCommit=false;throw new Error('Synthetic response lost after server settlement');}
 return Response.json(envelope());
};
const cfg={apiBase:'https://fixture.invalid',fetchFn};const ref={workflowId:'fixture-workflow',nodeId:'fixture-node'};
const adapter=new EntityProjectsAdapter(cfg,ref,'history-fixture');let project:any=await adapter.get('history-fixture');
project.metadata.name='First edit';adapter.assertActionAdmission();adapter.captureLogicalAction(project,'Rename');failAfterCommit=true;
await assert.rejects(()=>adapter.flushHistory());assert.equal(adapter.pendingActionCount(),1);assert.equal(version,2);
await adapter.flushHistory();assert.equal(adapter.pendingActionCount(),0);assert.equal(adapter.currentVersion(),2);assert.deepEqual(puts[0],puts[1]);assert.equal(records.length,1);
project.settings.background={type:'color',color:'#111111'};adapter.captureLogicalAction(project,'Background 1');project.settings.background={type:'color',color:'#222222'};adapter.captureLogicalAction(project,'Background 2');project.settings.background.color='#BADBAD';
await adapter.flushHistory();assert.equal(records.length,3);assert.equal(document.settings.background.color,'#222222');assert.equal(adapter.currentVersion(),4);
await adapter.navigateHistory('undo');assert.equal(document.settings.background.color,'#111111');assert.equal(adapter.historyState().historyHead,3);assert.equal(adapter.historyState().historyCursor,2);assert.equal(adapter.currentVersion(),5);
await adapter.navigateHistory('redo');assert.equal(document.settings.background.color,'#222222');assert.equal(adapter.currentVersion(),6);
await adapter.navigateHistory('undo');project=canonicalClone(splitVedDocument(document).project);project.metadata.name='New branch';adapter.captureLogicalAction(project,'Rename branch');await adapter.flushHistory();assert.deepEqual(records.map(r=>r.seq),[1,2,4]);assert.equal(adapter.historyState().historyHead,4);assert.equal(adapter.historyState().canRedo,false);
project=canonicalClone(splitVedDocument(document).project);project.metadata.name='Bypass';const beforeVersion=version;
await assert.rejects(()=>adapter.set({key:'history-fixture',value:project}),(e:any)=>e instanceof VedApiError && e.code==='history_action_required');assert.equal(version,beforeVersion);
const orderBypass:any=canonicalClone(splitVedDocument(document).project);orderBypass.scenes.reverse();
await assert.rejects(()=>adapter.set({key:'history-fixture',value:orderBypass}),(e:any)=>e instanceof VedApiError && e.code==='history_action_required');assert.equal(version,beforeVersion);adapter.dispose();
// Real CommandManager + settings Command + shared session, with a delayed media barrier.
const liveAdapter=new EntityProjectsAdapter(cfg,ref,'history-fixture');const serialized:any=await liveAdapter.get('history-fixture');
const editor=EditorCore.getInstance();editor.save.stop();editor.project.setPersistenceEnabled({enabled:false});
const active:any=canonicalClone(serialized);active.metadata.createdAt=new Date(active.metadata.createdAt);active.metadata.updatedAt=new Date(active.metadata.updatedAt);active.scenes=active.scenes.map((s:any)=>({...s,createdAt:new Date(s.createdAt),updatedAt:new Date(s.updatedAt)}));editor.project.setActiveProject({project:active});editor.scenes.initializeScenes({scenes:active.scenes,currentSceneId:active.currentSceneId});
let release!:()=>void;let barrier=new Promise<void>(resolve=>{release=resolve});let errors:unknown[]=[];
let settleMedia=()=>barrier;
const session=new VedHistorySession({editor,adapter:liveAdapter,settleMedia:()=>settleMedia(),restore:async()=>{},isLive:()=>true,isAdmitted:()=>true,onState:()=>{},onError:e=>errors.push(e)});editor.command.setSharedHistory(session);
const priorCount=records.length;await editor.project.updateSettings({settings:{background:{type:'color',color:'#ABCDEF'}}});
await assert.rejects(()=>editor.project.updateSettings({settings:{background:{type:'color',color:'#FFFFFF'}}}));assert.equal(editor.project.getActive().settings.background.type,'color');assert.equal((editor.project.getActive().settings.background as any).color,'#ABCDEF');
release();await session.flush();assert.equal(records.length,priorCount+1);assert.equal(document.settings.background.color,'#ABCDEF');assert.equal(errors.length,0);assert.equal(session.canUndo(),true);

const groupedBefore=records.length;
editor.command.executeGroup({run:()=>{
 void editor.project.updateSettings({settings:{background:{type:'color',color:'#111AAA'}}});
 void editor.project.updateSettings({settings:{background:{type:'color',color:'#222BBB'}}});
}});
await session.flush();assert.equal(records.length,groupedBefore+1);assert.equal(document.settings.background.color,'#222BBB');

const {storageService}=await import('../../packages/opencut-core/src/services/storage/service.ts');
const {createVedMediaPersistenceOverride}=await import('../../apps/web/src/editor/video-edit-media-upload.ts');
const {InsertElementCommand}=await import('../../packages/opencut-core/src/commands/timeline/element/insert-element.ts');
const {buildElementFromMedia}=await import('../../packages/opencut-core/src/timeline/element-utils.ts');
let unhandled:unknown[]=[];const onUnhandled=(error:unknown)=>unhandled.push(error);process.on('unhandledRejection',onUnhandled);
let uploadIndex=0;let rejectAt=1;
const handle=createVedMediaPersistenceOverride({apiBase:'https://fixture.invalid',workflowId:'fixture',adapter:liveAdapter,fetchFn:async()=>{
 uploadIndex++;if(uploadIndex===rejectAt)return new Response('Synthetic failed upload',{status:500});
 return Response.json({asset:{id:`00000000-0000-4000-8000-${String(uploadIndex).padStart(12,'0')}`,mimeType:'video/mp4',kind:'video',name:'fixture'}});
}});
settleMedia=()=>handle.drain();storageService.setMediaPersistenceOverride({override:handle});
const media:any={name:'failure-fixture.mp4',type:'video',file:new File(['fixture'],'failure-fixture.mp4',{type:'video/mp4'}),url:'',fps:30,width:640,height:360};
const failureHead=liveAdapter.historyState().historyHead;const failureRecords=records.length;
await assert.rejects(()=>editor.media.addMediaAsset({projectId:'history-fixture',asset:media}));
assert.equal(editor.media.getAssets().length,0);assert.equal(liveAdapter.pendingActionCount(),0);assert.equal(liveAdapter.historyState().historyHead,failureHead);assert.equal(records.length,failureRecords);assert.equal((document.mediaAssets??[]).length,0);
await assert.rejects(()=>session.flush());handle.dismissFailures();await session.flush();assert.equal(records.length,failureRecords);
// Partial two-file group: first settles, second rejects. Retain the first
// successful asset+insert as one clean action after verified failure dismissal.
rejectAt=uploadIndex+2;const beforePartial=records.length;
await assert.rejects(()=>editor.media.importMediaAssets({projectId:'history-fixture',assets:[media,{...media,name:'failed-second.mp4'}],onAsset:asset=>editor.command.execute({command:new InsertElementCommand({element:buildElementFromMedia({mediaId:asset.id,mediaType:'video',name:asset.name,startTime:0,duration:120000}),placement:{mode:'auto',trackType:'video'}})})}));
assert.equal(editor.media.getAssets().length,1);assert.equal(liveAdapter.pendingActionCount(),0);assert.equal(records.length,beforePartial);
handle.dismissFailures();await session.flush();assert.equal(records.length,beforePartial+1);assert.equal(document.mediaAssets.length,1);
const liveMediaId=editor.media.getAssets()[0]!.id;assert.equal(document.mediaAssets[0].id,liveMediaId);
assert.ok(document.scenes.every((scene:any)=>[scene.tracks.main,...scene.tracks.overlay,...scene.tracks.audio].every((track:any)=>track.elements.every((el:any)=>!el.mediaId||el.mediaId===liveMediaId))));
await editor.project.updateSettings({settings:{background:{type:'color',color:'#AFTERFAIL'}}});await session.flush();assert.equal(document.mediaAssets.length,1);
await new Promise(resolve=>setImmediate(resolve));assert.equal(unhandled.length,0);process.off('unhandledRejection',onUnhandled);storageService.setMediaPersistenceOverride({override:null});handle.dispose();
console.log('PASS shared-session actual host rejecting override: single failure leaves head/pending/doc unchanged; partial group retains first successful Add+Insert as one action after verified failure dismissal; failed second binding/element absent from next delta; no unhandled rejection.');
session.dispose();editor.command.setSharedHistory(null);editor.save.stop();liveAdapter.dispose();
const capacityAdapter=new EntityProjectsAdapter(cfg,ref,'history-fixture');const tiny:any=await capacityAdapter.get('history-fixture');
for(let i=0;i<8;i++){capacityAdapter.assertActionAdmission();tiny.metadata.name=`Small ${i}`;capacityAdapter.captureLogicalAction(tiny,'Small action');}
assert.equal(capacityAdapter.pendingActionCount(),8);assert.throws(()=>capacityAdapter.assertActionAdmission());capacityAdapter.dispose();
console.log('PASS actual adapter admits eight small UTF8-accounted candidates, refuses ninth BEFORE mutation; actionless scene-order replacement also rejected.');

console.log('PASS actual persistence adapter transport: stable lost-response retry, immutable per-action candidates, logical edits not coalesced, atomic head/version request fields, undo/redo cursor/tip, redo truncation, actionless semantic-save rejection. Real command/session waits media barrier and rejects second mutation before execution. In-memory synthetic server transport, NOT SQL/HTTP-route/browser acceptance.');
