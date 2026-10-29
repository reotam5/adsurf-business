import {test} from 'node:test';
import assert from 'node:assert/strict';
import {emptyStudio,saveNode,approveNode,restoreNode,staleReasons,makeFirstCut,current,impactedNodes} from '../apps/api/src/studio/domain.ts';
const content=(title:string)=>({title,description:'',prompt:''});
test('editing story retains downstream work but marks transitive versions stale',()=>{
 const d=emptyStudio();const s=saveNode(d,{kind:'story',content:content('Story'),dependencyIds:[]});approveNode(d,s.id);
 const p=saveNode(d,{kind:'prop',content:{...content('Bottle'),assetId:'asset'},dependencyIds:[s.id]});approveNode(d,p.id);
 const b=saveNode(d,{kind:'storyboard',content:{...content('Board'),assetId:'board'},dependencyIds:[p.id]});approveNode(d,b.id);
 saveNode(d,{id:s.id,kind:'story',content:content('New story'),dependencyIds:[]});
 assert.equal(d.nodes.length,3);assert.equal(current(b).content.assetId,'board');assert.equal(staleReasons(d,p).length,1);assert.equal(staleReasons(d,b).length,1);assert.equal(impactedNodes(d,s.id).length,2);
 assert.throws(()=>approveNode(d,b.id),/changed sources/);
});
test('unaffected branch stays approved, restoration is additive',()=>{
 const d=emptyStudio();const a=saveNode(d,{kind:'story',content:content('A'),dependencyIds:[]});const b=saveNode(d,{kind:'story',content:content('B'),dependencyIds:[]});approveNode(d,b.id);
 saveNode(d,{id:a.id,kind:'story',content:content('A2'),dependencyIds:[]});restoreNode(d,a.id,1);
 assert.equal(a.currentVersion,3);assert.equal(a.revisions.length,3);assert.equal(current(a).content.title,'A');assert.equal(b.approvedVersion,b.currentVersion);
});
test('cycles and approval without media rejected',()=>{
 const d=emptyStudio();const a=saveNode(d,{kind:'story',content:content('A'),dependencyIds:[]});const b=saveNode(d,{kind:'prop',content:content('B'),dependencyIds:[a.id]});
 assert.throws(()=>saveNode(d,{id:a.id,kind:'story',content:content('A'),dependencyIds:[b.id]}),/Circular/);
 approveNode(d,a.id);assert.throws(()=>approveNode(d,b.id),/image/);
});
test('first cut binds exact scene revisions with editable overlays',()=>{
 const d=emptyStudio();const c=saveNode(d,{kind:'clip',content:{...content('Clip'),assetId:'video',duration:4,overlayText:'Try it today'},dependencyIds:[]});approveNode(d,c.id);
 const cut=makeFirstCut(d,[c.id]);assert.equal(cut.segments[0].duration,4);assert.equal(cut.overlays[0].text,'Try it today');assert.equal(cut.segments[0].clipVersion,1);assert.equal(cut.music,null);
 saveNode(d,{id:c.id,kind:'clip',content:{...content('Clip v2'),assetId:'new'},dependencyIds:[]});assert.throws(()=>makeFirstCut(d,[c.id]),/Approve/);assert.equal(cut.segments[0].clipVersion,1);
});
test('restored dependency is not silently rebound to a newer source',()=>{
 const d=emptyStudio();const a=saveNode(d,{kind:'story',content:content('A'),dependencyIds:[]});const b=saveNode(d,{kind:'storyboard',content:content('B'),dependencyIds:[a.id]});saveNode(d,{id:a.id,kind:'story',content:content('A2'),dependencyIds:[]});restoreNode(d,b.id,1);assert.equal(current(b).dependencies[a.id],1);assert.ok(staleReasons(d,b).length);
});

import {replaceCompositionScene} from '../apps/api/src/studio/domain.ts';
test('scene replacement preserves overlay IDs and offers explicit short-clip timing choice',()=>{
 const d=emptyStudio();const c=saveNode(d,{kind:'clip',content:{...content('Clip'),assetId:'video',duration:5,overlayText:'Message'},dependencyIds:[]});approveNode(d,c.id);const timeline=makeFirstCut(d,[c.id]);const edit=saveNode(d,{kind:'composition',content:{...content('Edit'),composition:timeline},dependencyIds:[c.id]});
 saveNode(d,{id:c.id,kind:'clip',content:{...content('Clip new'),assetId:'video2',duration:3},dependencyIds:[]});approveNode(d,c.id);
 assert.throws(()=>replaceCompositionScene(d,edit.id,c.id,2,'keep-timing'),/shorter/);replaceCompositionScene(d,edit.id,c.id,2,'ripple');const next=current(edit).content.composition!;assert.equal(next.segments[0].duration,3);assert.equal(next.overlays[0].id,timeline.overlays[0].id);assert.equal(next.overlays[0].duration,3);assert.equal(edit.revisions.length,2);
});
test('timeline rejects overlapping scene clips and text beyond end',()=>{
 const d=emptyStudio();const c=saveNode(d,{kind:'clip',content:{...content('Clip'),assetId:'video',duration:5},dependencyIds:[]});approveNode(d,c.id);const t=makeFirstCut(d,[c.id]);t.segments.push({...t.segments[0],id:'duplicate',start:1});assert.throws(()=>saveNode(d,{kind:'composition',content:{...content('Bad'),composition:t},dependencyIds:[c.id]}),/overlap/);t.segments.pop();t.overlays.push({id:'late',text:'late',start:4,duration:3,x:.5,y:.8,fontSize:20,color:'#ffffff'});assert.throws(()=>saveNode(d,{kind:'composition',content:{...content('Bad'),composition:t},dependencyIds:[c.id]}),/beyond/);
});
import {approvedReferenceNodes} from '../apps/api/src/studio/domain.ts';
test('scene resolves approved storyboard resources transitively and drops face/outfit superseded by sheet',()=>{
 const d=emptyStudio();const face=saveNode(d,{kind:'character-face',content:{...content('Face'),assetId:'f'},dependencyIds:[]});approveNode(d,face.id);const outfit=saveNode(d,{kind:'character-outfit',content:{...content('Outfit'),assetId:'o'},dependencyIds:[]});approveNode(d,outfit.id);const sheet=saveNode(d,{kind:'character-sheet',content:{...content('Sheet'),assetId:'s'},dependencyIds:[face.id,outfit.id]});approveNode(d,sheet.id);const board=saveNode(d,{kind:'storyboard',content:{...content('Board'),assetId:'b'},dependencyIds:[sheet.id]});approveNode(d,board.id);const clip=saveNode(d,{kind:'clip',content:content('Clip'),dependencyIds:[board.id]});assert.deepEqual(approvedReferenceNodes(d,clip).map(n=>n.kind),['character-sheet','storyboard']);
 saveNode(d,{id:face.id,kind:'character-face',content:{...content('Face changed'),assetId:'f2'},dependencyIds:[]});assert.throws(()=>approvedReferenceNodes(d,clip),/Review and approve/);
});

test('duplicate layer IDs and duplicate first-cut scenes are rejected',()=>{const d=emptyStudio(),clip=saveNode(d,{kind:'clip',content:{...content('Clip'),assetId:'video',duration:4},dependencyIds:[]});approveNode(d,clip.id);assert.throws(()=>makeFirstCut(d,[clip.id,clip.id]),/only once/);const cut=makeFirstCut(d,[clip.id]);cut.overlays.push({id:cut.segments[0].id,text:'Duplicate',start:0,duration:1,x:.5,y:.8,fontSize:20,color:'#ffffff'});assert.throws(()=>saveNode(d,{kind:'composition',content:{...content('Edit'),composition:cut},dependencyIds:[clip.id]}),/unique/)});
