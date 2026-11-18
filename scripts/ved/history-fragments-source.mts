import assert from 'node:assert/strict';
import {
  canonicalStringify, sha256Hex, unknownDocumentRootKeys, normalizeFormatVersion, repairCurrentSceneId,
  computeDocumentDelta, verifyFragmentCoverage, deriveStoredFragments, fragmentsAllEqual,
  applyFragments, validateFragmentSet, projectFragment,
  hashFragments, requestDigest, recordBytes, deriveActionFromOps, actionGroupForKind,
  RETAINED_ACTIONS_PER_NODE, MAX_HISTORY_RECORD_BYTES, MAX_HISTORY_ENVELOPE_BYTES, MAX_HISTORY_FRAGMENTS,
  type Fragment,
} from '../../apps/api/src/node-studio/ved-history-fragments.ts';

// Deterministic canonicalization: key order must not change the digest.
const a={b:1,a:{z:[1,2],y:'x'}};
assert.equal(canonicalStringify(a), canonicalStringify({a:{y:'x',z:[1,2]},b:1}));
assert.equal(sha256Hex(canonicalStringify(a)).length,64);

// Issue #5 contract constants.
assert.equal(RETAINED_ACTIONS_PER_NODE,100);
assert.equal(MAX_HISTORY_ENVELOPE_BYTES,10*1024*1024);
assert.equal(MAX_HISTORY_RECORD_BYTES,8_100_000);
assert.equal(MAX_HISTORY_FRAGMENTS,2048);

const baseDoc=()=>({
  metadata:{name:'clip'},
  settings:{fps:30,canvasSize:{width:1920,height:1080}},
  currentSceneId:'scene-1',
  scenes:[{id:'scene-1',isMain:true,name:'S1',tracks:{main:{id:'main',type:'video',elements:[
    {id:'el-1',type:'image',name:'a',startTime:0,duration:6000,trimStart:0,trimEnd:0},
    {id:'el-2',type:'video',name:'b',startTime:100,duration:3000,trimStart:0,trimEnd:0},
  ]},overlay:[{id:'ov-1',type:'overlay',elements:[]}],audio:[]},bookmarks:[{id:'bm-1',time:50}]}],
  fonts:[{family:'Inter',weight:400,style:'normal',assets:[{contentId:'00000000-0000-4000-8000-000000000001',subset:'full'}]}],
  mediaAssets:[{id:'media-1',assetId:'00000000-0000-4000-8000-000000000002',kind:'image'}],
  autoAppendedAssetIds:[],
});

// Delta computation across every fragment scope.
const before=baseDoc();
const after=baseDoc();
after.settings={fps:60,canvasSize:{width:1920,height:1080}};
after.scenes[0].tracks.main.elements[0]={...after.scenes[0].tracks.main.elements[0],name:'renamed',duration:7000};
after.scenes[0].tracks.main.elements.splice(1,1); // remove el-2
after.scenes[0].tracks.overlay.push({id:'ov-2',type:'overlay',elements:[{id:'el-9',type:'text',name:'t',startTime:0,duration:1000,trimStart:0,trimEnd:0}]});
after.scenes.push({id:'scene-2',isMain:false,name:'S2',tracks:{main:{id:'main-2',type:'video',elements:[]},overlay:[],audio:[]}});
after.mediaAssets.push({id:'media-2',assetId:'00000000-0000-4000-8000-000000000003',kind:'video'});
after.fonts.push({family:'Noto Sans JP',weight:700,style:'normal',assets:[{contentId:'00000000-0000-4000-8000-000000000004',subset:'jp'}]});
after.autoAppendedAssetIds=['00000000-0000-4000-8000-000000000003'];
const delta=computeDocumentDelta(before,after);
const scopes=delta.map(f=>f.scope).sort();
assert.deepEqual(scopes,['autoAppends','element','element','fontDeclaration','mediaBinding','scene','settings','track']);
// el-1 changed and el-2 removed land as element fragments; el-9 rides inside
// the added overlay track fragment (its own scope), so exactly one removal.
assert.equal(delta.filter(f=>f.scope==='element'&&f.value===null).length,1); // el-2 removal
const removed=delta.find(f=>f.scope==='element'&&f.value===null) as Fragment&{elementId:string};
assert.equal(removed.elementId,'el-2');
assert.equal(delta.some(f=>f.scope==='track'&&f.trackId==='ov-2'),true);

// Coverage: supplied delta from a client with the same prediction passes.
assert.equal(verifyFragmentCoverage(delta,after,delta),null);
// Wrong value fails.
const wrongVal=delta.map(f=>f.scope==='settings'?{...f,value:{fps:24}}:f);
assert.match(verifyFragmentCoverage(wrongVal,after,delta)!, /value mismatch/);
// Stray fragment fails.
const stray=[...delta,{scope:'metadata',value:after.metadata} as Fragment];
assert.match(verifyFragmentCoverage(stray,after,delta)!, /stray fragment/);
// Uncovered change fails.
const missing=[...delta.slice(1)];
assert.match(verifyFragmentCoverage(missing,after,delta)!, /uncovered change/);
// Ancestor coalescing: supplying the whole scene covers scene-scoped changes.
const sceneFrag=delta.find(f=>f.scope==='scene')!;
assert.equal(verifyFragmentCoverage([sceneFrag],after,[sceneFrag]),null);
assert.equal(verifyFragmentCoverage([sceneFrag],after,[...delta.filter(f=>f.scope!=='scene'),sceneFrag])!==null,true); // still uncovered others

// Round-trip: after-fragments applied to before === after; before-fragments
// applied to after === before (undo direction).
const stored=deriveStoredFragments(before,after,delta,delta);
assert.equal(fragmentsAllEqual(stored.before,stored.after),false);
const forward=applyFragments(before,stored.after);
assert.equal(canonicalStringify(forward),canonicalStringify(after));
const backward=applyFragments(after,stored.before);
assert.equal(canonicalStringify(backward),canonicalStringify(before));

// No-op detection: identical docs yield an empty delta and equal fragments.
assert.equal(computeDocumentDelta(before,baseDoc()).length,0);
const noopStored=deriveStoredFragments(before,baseDoc(),[],[]);
assert.equal(fragmentsAllEqual(noopStored.before,noopStored.after),true);

// Normalization extras: server adds a change the client did not supply
// (e.g. fps normalization) and stored fragments capture it via final delta.
const clientDelta=computeDocumentDelta(before,{...baseDoc(),settings:{fps:60,canvasSize:{width:1920,height:1080}}});
const serverFinal={...baseDoc(),settings:{fps:60,canvasSize:{width:1920,height:1080}},autoAppendedAssetIds:['auto-1']};
const finalDelta=computeDocumentDelta(before,serverFinal);
const stored2=deriveStoredFragments(before,serverFinal,clientDelta,finalDelta);
assert.equal(stored2.after.some(f=>f.scope==='autoAppends'),true);
assert.equal(canonicalStringify(applyFragments(before,stored2.after)),canonicalStringify(serverFinal));
assert.equal(canonicalStringify(applyFragments(serverFinal,stored2.before)),canonicalStringify(before));

// Fragment-set validation: duplicates and ancestor+descendant rejected.
assert.equal(validateFragmentSet(delta),null);
assert.match(validateFragmentSet([delta[0],delta[0]])!, /duplicate/i);
const sceneOf1=after.scenes[0];
const anc=[{scope:'scene',sceneId:'scene-1',value:sceneOf1} as Fragment,{scope:'markers',sceneId:'scene-1',value:[]} as Fragment];
assert.notEqual(validateFragmentSet(anc),null); // scene + its markers duplicate
// Projection by index: removing then re-adding uses recorded indices.
const proj=projectFragment(before,{scope:'element',sceneId:'scene-1',trackId:'main',elementId:'el-1',value:null});
assert.equal((proj.value as {name:string}).name,'a');

// Digest determinism and record bound.
const d1=requestDigest({actionId:'00000000-0000-4000-8000-0000000000aa',kind:'edit',afterFragments:delta,payload:{ops:[{op:'settings.update'}]}});
const d2=requestDigest({actionId:'00000000-0000-4000-8000-0000000000aa',kind:'edit',afterFragments:delta,payload:{ops:[{op:'settings.update'}]}});
assert.equal(d1,d2);
assert.notEqual(d1,requestDigest({actionId:'00000000-0000-4000-8000-0000000000ab',kind:'edit',afterFragments:delta,payload:{ops:[{op:'settings.update'}]}}));
assert.equal(hashFragments(stored.after),hashFragments(deriveStoredFragments(before,after,delta,delta).after));
const bytes=recordBytes({before:stored.before,after:stored.after,label:'test',kind:'edit',group:'timeline',actionId:'00000000-0000-4000-8000-0000000000aa',requestDigest:d1});
assert.ok(bytes>0&&bytes<MAX_HISTORY_RECORD_BYTES);

// Action metadata derived from ops for ops-mode callers.
assert.deepEqual(deriveActionFromOps([{op:'media.add_asset'}]),{kind:'media',label:'media.add_asset'});
assert.deepEqual(deriveActionFromOps([{op:'scene.add'},{op:'element.add'}]),{kind:'batch',label:'scene.add +1'});
assert.deepEqual(deriveActionFromOps([]),{kind:'edit',label:'save'});
assert.equal(actionGroupForKind('mask'),'effects');
assert.equal(actionGroupForKind('unknown-kind'),null);

// H1: track removals carry BEFORE lane+index; undo reinserts into the exact
// lane and position (an audio track must not fall back to overlay).
const lanes=baseDoc();
lanes.scenes[0].tracks.overlay.push({id:'ov-9',type:'overlay',elements:[]});
lanes.scenes[0].tracks.audio=[{id:'au-1',type:'audio',elements:[{id:'el-a',type:'audio',name:'sfx',startTime:0,duration:2000,trimStart:0,trimEnd:0}]},{id:'au-2',type:'audio',elements:[]}];
const lanesAfter=baseDoc();
lanesAfter.scenes[0].tracks.overlay=lanesAfter.scenes[0].tracks.overlay.filter(t=>t.id!=='ov-1'); // remove FIRST overlay
lanesAfter.scenes[0].tracks.audio=[{id:'au-2',type:'audio',elements:[]}]; // remove FIRST audio track
const laneDelta=computeDocumentDelta(lanes,lanesAfter);
const ovRem=laneDelta.find(f=>f.scope==='track'&&f.trackId==='ov-1') as any;
const auRem=laneDelta.find(f=>f.scope==='track'&&f.trackId==='au-1') as any;
assert.equal(ovRem.value,null);assert.equal(ovRem.lane,'overlay');assert.equal(ovRem.index,0);
assert.equal(auRem.value,null);assert.equal(auRem.lane,'audio');assert.equal(auRem.index,0);
const laneStored=deriveStoredFragments(lanes,lanesAfter,laneDelta,laneDelta);
const laneForward=applyFragments(lanes,laneStored.after) as any;
assert.equal(canonicalStringify(laneForward),canonicalStringify(lanesAfter));
const laneUndo=applyFragments(lanesAfter,laneStored.before) as any;
assert.equal(canonicalStringify(laneUndo),canonicalStringify(lanes)); // audio back in audio lane at 0, overlay at 0
assert.equal(laneUndo.scenes[0].tracks.audio[0].id,'au-1');
assert.equal(laneUndo.scenes[0].tracks.overlay[0].id,'ov-1');
assert.equal((laneUndo.scenes[0].tracks.overlay??[]).some((t:any)=>t.id==='au-1'),false);

// Closed root coverage policy: timestamp-only autosave is a no-op delta.
const tsOnly=baseDoc();tsOnly.metadata={...tsOnly.metadata,updatedAt:'2026-11-15T00:00:00.000Z',createdAt:'2026-11-14T00:00:00.000Z',duration:999,thumbnail:'x'};
(tsOnly.scenes[0] as any).updatedAt='2026-11-15T00:00:00.000Z';
assert.equal(computeDocumentDelta(before,tsOnly).length,0);
// currentSceneId navigation alone is never an action.
const navOnly=baseDoc();navOnly.currentSceneId='scene-9';
assert.equal(computeDocumentDelta(before,navOnly).length,0);
// version(format) root is never diffed.
const verOnly=baseDoc();(verOnly as any).version=99;
assert.equal(computeDocumentDelta(before,verOnly).length,0);
// timelineViewState is a legitimate view-only serializer field: preserved
// in the closed root set, never diffed (no action), never pruned.
const withView=baseDoc();(withView as any).timelineViewState={zoomLevel:2,scrollLeft:120,playheadTime:500};
assert.equal(computeDocumentDelta(before,withView).length,0);
assert.deepEqual(unknownDocumentRootKeys(withView),[]);
// Unknown roots are DIAGNOSED at admission (explicit rejection), never
// silently pruned; format version defaults to 31.
assert.deepEqual(unknownDocumentRootKeys({...baseDoc(),futureField:{x:1}} as any),['futureField']);
const normalized=normalizeFormatVersion({...baseDoc(),version:undefined} as any) as any;
assert.equal(normalized.version,31);
// Undo/redo scene removal repairs navigation to the main scene.
const removedScene=applyFragments(after,stored.before) as any;
assert.equal(repairCurrentSceneId({...removedScene,currentSceneId:'scene-2'}).currentSceneId,'scene-1');

console.log('PASS history fragment core: canonical digests, 8-scope delta, coverage acceptance+4 rejection classes, ancestor coalescing, forward/undo round-trips, no-op detection, normalization-extra capture, dup/ancestor validation, index projection, digest determinism, record bound, ops-derived metadata. Pure source harness; DB admission/locking runs on the Mac side.');
