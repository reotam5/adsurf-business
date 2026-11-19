import assert from 'node:assert/strict';
import {Input} from 'mediabunny';
import {VideoCache,videoCache} from '../../../packages/opencut-core/src/services/video-cache/service.js';
import {buildScene} from '../../../packages/opencut-core/src/services/renderer/scene-builder.js';
import {resolveRenderTree} from '../../../packages/opencut-core/src/services/renderer/resolve.js';
const file=new File(['synthetic'],'fixture');
const cache=new VideoCache() as any;let disposed=0;
cache.initializeSink=async({mediaId}:{mediaId:string})=>{cache.sinks.set(mediaId,{currentFrame:null,input:{dispose(){disposed++;}},iterator:null});};
cache.resolveFrame=async({sinkData,time}:{sinkData:any;time:number})=>{const result={timestamp:time};sinkData.currentFrame=result;return result;};
const [a,b]=await Promise.all([cache.getFrameAt({mediaId:'asset',consumerId:'out',file,time:1.99}),cache.getFrameAt({mediaId:'asset',consumerId:'in',file,time:.1})]);assert.equal(a.timestamp,1.99);assert.equal(b.timestamp,.1);
cache.clearVideo({mediaId:'asset'});assert.equal(cache.getStats().totalSinks,0);assert.equal(disposed,2);
let unblock!:()=>void;cache.frameChain.set(JSON.stringify(['asset','same']),new Promise<void>(r=>unblock=r));
const queued=Promise.all([cache.getFrameAt({mediaId:'asset',consumerId:'same',file,time:1.99}),cache.getFrameAt({mediaId:'asset',consumerId:'same',file,time:.1})]);await new Promise(r=>setImmediate(r));unblock();const [stale,latest]=await queued;assert.ok(stale===null || stale.timestamp===.1);assert.equal(latest.timestamp,.1);cache.clearAll();
let maxSinks=0;
for(let i=0;i<1000;i++) {const active={mediaId:'asset',consumerId:'element'+i};cache.retainConsumers([active]);await cache.getFrameAt({...active,file,time:0});maxSinks=Math.max(maxSinks,cache.getStats().totalSinks);assert.equal(cache.lifecycleTokens.size,1);}
assert.equal(maxSinks,1);cache.retainConsumers([]);for(const key of ['sinks','initPromises','frameChain','seekGenerations','lifecycleTokens','pendingInputs'])assert.equal(cache[key].size,0,key);
let finishFrame!:(value:any)=>void;cache.resolveFrame=async()=>new Promise(resolve=>finishFrame=resolve);
const inFlight=cache.getFrameAt({mediaId:'asset',consumerId:'flight',file,time:0});await new Promise(r=>setImmediate(r));cache.clearAll();finishFrame({timestamp:0});assert.equal(await inFlight,null);assert.equal(cache.getStats().totalSinks,0);assert.equal(cache.lifecycleTokens.size,0);
// Exercise actual initializeSink using a deferred Input.getPrimaryVideoTrack.
const originalTrack=Input.prototype.getPrimaryVideoTrack,originalDispose=Input.prototype.dispose;
const waits:Array<(value:any)=>void>=[];let actualDisposals=0;
Input.prototype.getPrimaryVideoTrack=function(){return new Promise(resolve=>waits.push(resolve));} as any;
Input.prototype.dispose=function(){actualDisposals++;return originalDispose.call(this);};
try {
 const pending=new VideoCache() as any;
 const old=pending.getFrameAt({mediaId:'asset',consumerId:'pending',file,time:0});assert.equal(pending.getStats().pendingInitializations,1);
 pending.clearAll();assert.equal(actualDisposals,1);assert.equal(pending.pendingInputs.size,0);assert.equal(pending.lifecycleTokens.size,0);
 const newer=pending.getFrameAt({mediaId:'asset',consumerId:'pending',file,time:0});assert.equal(pending.getStats().pendingInitializations,1);
 waits[0]({});assert.equal(await old,null);assert.equal(pending.getStats().pendingInitializations,1,'old finally must not delete replacement');assert.equal(pending.pendingInputs.size,1);
 pending.clearVideo({mediaId:'asset'});assert.equal(actualDisposals,2);waits[1]({});assert.equal(await newer,null);assert.equal(pending.getStats().totalSinks,0);assert.equal(pending.getStats().pendingInitializations,0);assert.equal(pending.lifecycleTokens.size,0);assert.equal(actualDisposals,2,'no double dispose');
} finally {Input.prototype.getPrimaryVideoTrack=originalTrack;Input.prototype.dispose=originalDispose;}
// Actual scene/window collection, including held outgoing and independent blur.
const params={'transform.positionX':0,'transform.positionY':0,'transform.scaleX':1,'transform.scaleY':1,'transform.rotate':0,opacity:1,blendMode:'normal'};
const clips=[{id:'one',type:'video',mediaId:'asset',startTime:0,duration:240000,trimStart:0,trimEnd:0,params},{id:'two',type:'video',mediaId:'asset',startTime:240000,duration:240000,trimStart:0,trimEnd:0,params,transitionIn:{id:'cross',type:'crossfade',duration:30000,params:{}}}];
const scene=buildScene({canvasSize:{width:320,height:180},tracks:{main:{id:'main',name:'Main',type:'video',elements:clips},overlay:[],audio:[]},mediaAssets:[{id:'asset',type:'video',file,url:'blob:synthetic'}],duration:480000,background:{type:'blur',blurIntensity:10}} as any);
const originalRetain=videoCache.retainConsumers,originalGet=videoCache.getFrameAt;let active:any[]=[];
videoCache.retainConsumers=(list)=>{active=list;};videoCache.getFrameAt=async()=>null;
try {for(const [seconds,count]of [[.5,2],[2.1,3],[2.3,2],[4,0]]){await resolveRenderTree({node:scene,renderer:{width:320,height:180} as any,time:seconds*120000});assert.equal(active.length,count,'active consumers at'+seconds);}}
finally{videoCache.retainConsumers=originalRetain;videoCache.getFrameAt=originalGet;}
console.log('PASS cache consumer isolation, 1000 sequential element bound, active transition/blur windows, pending-only clear, late-init replacement and single dispose');
