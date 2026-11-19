import assert from 'node:assert/strict';
import fs from 'node:fs';
import {applyVideoEditOps} from '../../../packages/opencut-core/src/platform/document-ops.js';
import {resolveTransitionWindow} from '../../../packages/opencut-core/src/transitions/index.js';
const doc=JSON.parse(fs.readFileSync(new URL('./synthetic-input.json', import.meta.url),'utf8')).document;
const first=doc.scenes[0].tracks.main.elements[0];first.id='a';first.duration=240000;
const b={...structuredClone(first),id:'b',startTime:240000,duration:12000};const c={...structuredClone(first),id:'c',startTime:252000,duration:240000};doc.scenes[0].tracks.main.elements=[first,b,c];
const add=(id:string,duration:number)=>({op:'transition.add',trackId:'main',elementId:id,type:'crossfade',duration});
assert.throws(()=>applyVideoEditOps(doc,[add('b',30000)]));
const accepted:any=applyVideoEditOps(doc,[add('b',12000),add('c',30000)]);assert.equal(accepted.scenes[0].tracks.main.elements[1].transitionIn.duration,12000);assert.equal(accepted.scenes[0].tracks.main.elements[2].transitionIn.duration,30000);
assert.throws(()=>applyVideoEditOps(accepted,[{op:'transition.update',trackId:'main',elementId:'b',patch:{duration:30000}}]));
const head={pairId:'ab',role:'incoming' as const,type:'crossfade',duration:12000 as any,params:{}};const tail={...head,pairId:'bc',role:'outgoing' as const,duration:30000 as any};
for(const t of [0,11999,12000,12001,41999,42000]){const w=resolveTransitionWindow({clipTime:t as any,duration:12000 as any,transition:head,transitionOut:tail});if(t<12000)assert.ok(!w.expired&&w.blend?.role==='incoming');else if(t<42000)assert.ok(!w.expired&&w.blend?.role==='outgoing');else assert.ok(w.expired);}
console.log('PASS actual reducer rejects head longer than short middle, accepts later outgoing longer than middle; head/tail windows disjoint at exact seam and end ticks');
