import assert from 'node:assert/strict';
import {buildScene} from '../../../packages/opencut-core/src/services/renderer/scene-builder.js';
const filter={id:'brightness80',type:'brightness',enabled:true,params:{amount:80}};
const params={'transform.positionX':0,'transform.positionY':0,'transform.scaleX':1,'transform.scaleY':1,'transform.rotate':0,opacity:1,blendMode:'normal'};
for(const kind of ['video','image']){
 const element={id:'clip',type:kind,mediaId:'media',startTime:0,duration:240000,trimStart:0,trimEnd:0,params,filters:[filter]};
 const root=buildScene({canvasSize:{width:320,height:180},tracks:{main:{id:'main',name:'Main',type:'video',hidden:false,muted:false,elements:[element]},overlay:[],audio:[]},mediaAssets:[{id:'media',type:kind,file:new File(['fixture'],'fixture'),url:'blob:synthetic'}],duration:240000,background:{type:'color',color:'#000000'}} as never);
 const node=root.children.find(n=>(n.params as any).filters);assert.ok(node,kind+' filter wiring');assert.deepEqual((node.params as any).filters,[filter]);
}
console.log('PASS video+image scene filters forwarded');
