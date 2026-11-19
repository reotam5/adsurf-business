import assert from 'node:assert/strict';
import {computeDocumentDelta,deriveStoredFragments,applyFragments,canonicalStringify} from '../../packages/opencut-core/src/platform/history-fragments.ts';
const element=(id:string)=>({id,type:'text',name:id,startTime:0,duration:120000,trimStart:0,trimEnd:0,params:{content:id}});
const track=(id:string)=>({id,type:'text',name:id,elements:[0,1,2,3].map(i=>element(`${id}-${i}`))});
const scene=(id:string,isMain=false)=>({id,name:id,isMain,tracks:{main:{id:`${id}-main`,type:'video',name:'Main',elements:[]},overlay:[0,1,2,3].map(i=>track(`${id}-ov${i}`)),audio:[{id:`${id}-au`,type:'audio',name:'Audio',elements:[]}]},bookmarks:[]});
const base={metadata:{id:'fixture',name:'Fixture'},settings:{},version:31,currentSceneId:'s0',scenes:[0,1,2,3].map(i=>scene(`s${i}`,i===0)),mediaAssets:[0,1,2,3].map(i=>({id:`m${i}`,assetId:`a${i}`}))};
function check(after:any,label:string){const delta=computeDocumentDelta(base,after);assert.ok(delta.length,label+' must be a semantic edit');const stored=deriveStoredFragments(base,after,delta,delta);assert.equal(canonicalStringify(applyFragments(base,stored.after)),canonicalStringify(after),label+' forward');assert.equal(canonicalStringify(applyFragments(after,stored.before)),canonicalStringify(base),label+' undo');}
function permutations<T>(xs:T[]):T[][]{return xs.length?xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>j!==i)).map(rest=>[x,...rest])):[[]];}
let count=0;
for(const order of permutations([0,1,2,3])){
 if(order.every((n,i)=>n===i))continue;
 for(const kind of ['scene','track','element','media']){
  const after=structuredClone(base);
  if(kind==='scene')after.scenes=order.map(i=>after.scenes[i]);
  if(kind==='track')after.scenes[0].tracks.overlay=order.map(i=>after.scenes[0].tracks.overlay[i]);
  if(kind==='element')after.scenes[0].tracks.overlay[0].elements=order.map(i=>after.scenes[0].tracks.overlay[0].elements[i]);
  if(kind==='media')after.mediaAssets=order.map(i=>after.mediaAssets[i]);
  check(after,kind+order.join(''));count++;
 }
}
const lanes:any=structuredClone(base);const moved=lanes.scenes[0].tracks.overlay.splice(1,1)[0];moved.type='audio';lanes.scenes[0].tracks.audio.push(moved);check(lanes,'track lane move');
for(const kind of ['scene','track','element','media']){
 const after=structuredClone(base);
 if(kind==='scene'){after.scenes.reverse();after.scenes.splice(1,1);after.scenes.push(scene('new-scene'));}
 if(kind==='track'){after.scenes[0].tracks.overlay.reverse();after.scenes[0].tracks.overlay.splice(1,1);after.scenes[0].tracks.overlay.push(track('new-track'));}
 if(kind==='element'){after.scenes[0].tracks.overlay[0].elements.reverse();after.scenes[0].tracks.overlay[0].elements.splice(1,1);after.scenes[0].tracks.overlay[0].elements.push(element('new-element'));}
 if(kind==='media'){after.mediaAssets.reverse();after.mediaAssets.splice(1,1);after.mediaAssets.push({id:'new-media',assetId:'new-asset'});}
 check(after,kind+' mixed insert/remove/reorder');
}
console.log(`PASS ${count} pure-order forward/undo permutations plus cross-lane track move and mixed insert/remove/reorder for scenes/tracks/elements/media. Shared source algorithm only, not UI/DB acceptance.`);
