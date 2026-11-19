import assert from 'node:assert/strict';
import {applyVideoEditOps,DocumentOpError} from '../../../packages/opencut-core/src/platform/document-ops.js';
import {findTransitionPredecessor,transitionDurationLimit,TRANSITION_PREDECESSOR_ERROR_CODE,transitionPredecessorMessage,unavailableTransitionMediaType} from '../../../packages/opencut-core/src/transitions/index.js';
const incoming={id:'in',type:'image',mediaId:'m',startTime:12000,duration:48000,trimStart:0,trimEnd:0,params:{}};
const make=(type:string)=>({scenes:[{id:'s',tracks:{main:{id:'main',type:'video',elements:[{id:'out',type,startTime:0,duration:12000,trimStart:0,trimEnd:0,params:{}},incoming]},overlay:[],audio:[]}}],currentSceneId:'s'});
const add={op:'transition.add',trackId:'main',elementId:'in',type:'crossfade',duration:30000,id:'tr'};
for(const type of ['video','image','text','sticker','graphic']){
 const base=make(type),before=JSON.stringify(base);assert.equal(findTransitionPredecessor({elements:base.scenes[0].tracks.main.elements as any,elementId:'in'})?.id,'out');
 const a:any=applyVideoEditOps(base,[add]);assert.equal(a.scenes[0].tracks.main.elements[1].transitionIn.duration,30000);assert.equal(JSON.stringify(base),before);
 const u:any=applyVideoEditOps(a,[{op:'transition.update',trackId:'main',elementId:'in',patch:{duration:48000,type:'slide'}}]);assert.equal(u.scenes[0].tracks.main.elements[1].transitionIn.duration,48000);
 const removed:any=applyVideoEditOps(u,[{op:'transition.remove',trackId:'main',elementId:'in'}]);assert.equal(removed.scenes[0].tracks.main.elements[1].transitionIn,undefined);
}
for(const type of ['effect','audio']){
 const base:any=make(type);base.scenes[0].tracks.main.elements.unshift({id:'older',type:'video',startTime:0,duration:12000});const before=JSON.stringify(base);
 assert.equal(findTransitionPredecessor({elements:base.scenes[0].tracks.main.elements,elementId:'in'}),null);
 assert.throws(()=>applyVideoEditOps(base,[add]),e=>e instanceof DocumentOpError&&e.code===TRANSITION_PREDECESSOR_ERROR_CODE&&e.message===transitionPredecessorMessage(type));assert.equal(JSON.stringify(base),before);
 base.scenes[0].tracks.main.elements.at(-1).transitionIn={id:'legacy',type:'crossfade',duration:30000,params:{}};
 const persisted=JSON.stringify(base);assert.throws(()=>applyVideoEditOps(base,[{op:'transition.update',trackId:'main',elementId:'in',patch:{duration:20000}}]));assert.equal(JSON.stringify(base),persisted);
 const removed:any=applyVideoEditOps(base,[{op:'transition.remove',trackId:'main',elementId:'in'}]);assert.equal(removed.scenes[0].tracks.main.elements.at(-1).transitionIn,undefined);
}
assert.equal(transitionDurationLimit(incoming.duration),48000);
console.log('PASS5drawable predecessors add/update/remove meaningful deltas;2nonvisual same reason/code no skip/no mutation;legacy invalid retained until explicit remove;incoming duration limit48000>predecessor12000');
for(const type of ['video','image','text','sticker','graphic'])for(const duration of [11000,13000]){
 const base:any=make(type);base.scenes[0].tracks.main.elements[0].duration=duration;const before=JSON.stringify(base);
 assert.throws(()=>applyVideoEditOps(base,[add]),e=>e instanceof DocumentOpError&&e.code===TRANSITION_PREDECESSOR_ERROR_CODE&&e.message===transitionPredecessorMessage(type)&&!e.message.includes(type));
 assert.equal(JSON.stringify(base),before);
}
console.log('PASS10 drawable gap/overlap refusals: reason-specific Japanese diagnosis, no mutation');

const endpoint={type:'image',mediaId:'m'};
for(const assets of [[],[{id:'m',type:'image',url:'fixture'}],[{id:'m',type:'image',file:{}}],[{id:'m',type:'video',url:'fixture',file:{}}]])assert.equal(unavailableTransitionMediaType([endpoint],assets),'image');
assert.equal(unavailableTransitionMediaType([endpoint],[{id:'m',type:'image',url:'fixture',file:{}}]),null);
console.log('PASS availability absent/file/url/type mismatch and restored metadata checks');
