import assert from 'node:assert/strict';
import {renderCrossfadeFrame} from '../../../packages/opencut-core/src/services/renderer/compositor/render-crossfade.js';
import {buildScene} from '../../../packages/opencut-core/src/services/renderer/scene-builder.js';
const layer=(id:string,role:'outgoing'|'incoming',pairId:string)=>({type:'layer' as const,textureId:id,transform:{}as any,opacity:1,blendMode:'normal' as const,effectPassGroups:[],mask:null,dissolve:{pairId,role,progress:.4}});
const frame={width:160,height:90,clear:{color:[0,0,0,1]as[number,number,number,number]},items:[layer('a','outgoing','p'),layer('b','incoming','p'),layer('c','outgoing','q'),layer('d','incoming','q')]};
for(let failAt=0;failAt<12;failAt++){
 let step=0,max=0,canvases=0;const owned=new Set<string>();const tick=()=>{if(++step===failAt)throw Error('injected');};
 const ctx={clearRect(){tick();},drawImage(){tick();}};
 try{renderCrossfadeFrame(frame,{render(){tick();},source(){return{}as any;},createCanvas(){canvases++;return{getContext:()=>ctx}as any;},upload(id){owned.add(id);max=Math.max(max,owned.size);tick();},release(id){owned.delete(id);}});}catch(e){assert.match((e as Error).message,/injected/);}
 assert.equal(owned.size,0,'all GPU ids cleaned at fail point '+failAt);assert.ok(max<=2);assert.ok(canvases<=1);
}
const params={'transform.positionX':0,'transform.positionY':0,'transform.scaleX':1,'transform.scaleY':1,'transform.rotate':0,opacity:1,blendMode:'normal'};
function build(elements:any[]){return buildScene({canvasSize:{width:160,height:90},tracks:{main:{id:'main',type:'video',name:'main',elements,muted:false,hidden:false},overlay:[],audio:[]},mediaAssets:[{id:'m',type:'image',file:new File(['x'],'x'),url:'blob:test'}],duration:720000,background:{type:'color',color:'#000000'}}as never);}
const image=(id:string,start:number,duration:number,transition=false)=>({id,type:'image',mediaId:'m',startTime:start,duration,trimStart:0,trimEnd:0,params,...transition?{transitionIn:{id:'t'+id,type:'crossfade',duration:30000,params:{}}}:{}});
const chain=build([image('a',0,240000),image('b',240000,240000,true),image('c',480000,240000,true)]);const middle=chain.children.find(x=>(x.params as any).timeOffset===240000)!;assert.equal((middle.params as any).transition.role,'incoming');assert.equal((middle.params as any).transitionOut.role,'outgoing');
// Stale crossing references cannot attach to an older non-adjacent predecessor.
const stale=build([image('a',0,240000),image('b',120000,240000),image('c',240000,240000,true),image('d',360000,240000,true)]);assert.ok(stale.children.every(x=>!(x.params as any).transition&&!(x.params as any).transitionOut));
console.log('PASS temporary texture cleanup on injected partial-upload/render/draw failure, max2 temporary ids/one canvas; builder preserves chain and uses shared immediate predecessor');
