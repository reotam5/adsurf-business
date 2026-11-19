import assert from 'node:assert/strict';
import {withSharedRenderFrame,withExportSession} from '../../../packages/opencut-core/src/services/renderer/frame-transaction.js';
let running=0,max=0;const order:number[]=[];let release!:()=>void;
const gate=new Promise<void>(r=>release=r);
const jobs=Array.from({length:7},(_,i)=>withSharedRenderFrame(async()=>{running++;max=Math.max(max,running);if(i===0)await gate;order.push(i);running--;return i;}));
await assert.rejects(withSharedRenderFrame(async()=>9),/queue is busy/);
const protectedFrame=withExportSession(async()=>{
 await assert.rejects(withExportSession(async()=>0),/export is already in progress/);
 return withSharedRenderFrame(async()=>{order.push(7);return 7;},{exportFrame:true});
});
release();assert.deepEqual(await Promise.all([...jobs,protectedFrame]),[0,1,2,3,4,5,6,7]);assert.equal(max,1);assert.deepEqual(order,[0,1,2,3,4,5,6,7]);
await assert.rejects(withSharedRenderFrame(async()=>{throw Error('synthetic failure');}),/synthetic failure/);assert.equal(await withSharedRenderFrame(async()=>42),42);
let frames=0,rejected=0;const ordinaryJobs:Promise<unknown>[]=[];
await withExportSession(async()=>{
 for(let i=0;i<240;i++){
  // Simulate repeated thumbnail bursts before each export frame. Ordinary
  // saturation must never consume the reserved frame slot or fail this export.
  for(let j=0;j<32;j++)ordinaryJobs.push(withSharedRenderFrame(async()=>j).catch(e=>{assert.match(e.message,/queue is busy/);rejected++;}));
  await withSharedRenderFrame(async()=>{frames++;},{exportFrame:true});
 }
});await Promise.all(ordinaryJobs);assert.equal(frames,240);assert.ok(rejected>=240*25);
await assert.rejects(withExportSession(async()=>{throw Error('export failure');}),/export failure/);
assert.equal(await withExportSession(async()=>withSharedRenderFrame(async()=>99,{exportFrame:true})),99);
await assert.rejects(withSharedRenderFrame(async()=>0,{exportFrame:true}),/Invalid export frame admission/);
console.log(`PASS FIFO, one active,7 ordinary+1 reserved export bound,240 export frames survive ${rejected} rejected burst requests, second-export gate, frame/session failure recovery`);
