import assert from 'node:assert/strict';
import {applyVideoEditOps} from '../../packages/opencut-core/src/platform/document-ops.ts';
import {validateOpPayload} from '../../packages/opencut-core/src/platform/op-schemas.ts';
import {getVideoEditorCatalog} from '../../packages/opencut-core/src/platform/editor-catalog.ts';
import {buildDefaultMaskInstance, registerDefaultMasks} from '../../packages/opencut-core/src/masks/index.ts';
const fixture=()=>({scenes:[{id:'scene',isMain:true,tracks:{main:{id:'main',type:'video',elements:[{id:'image',type:'image',name:'blue',mediaId:'media',startTime:0,duration:600000,trimStart:0,trimEnd:0,params:{opacity:1}}]},overlay:[],audio:[]}}],mediaAssets:[{id:'media',assetId:'00000000-0000-4000-8000-000000000001',kind:'image'}],settings:{}});
registerDefaultMasks();
const catalog=getVideoEditorCatalog();
assert.equal(catalog.masks.length,9);
for(const type of ["split","cinematic-bars","rectangle","ellipse","heart","diamond","star","text","freeform"]) assert(catalog.masks.some((m)=>m.type===type));
assert.equal(validateOpPayload("mask.add",{op:"mask.add",trackId:"main",elementId:"image",maskType:"unknown",elementSize:{width:640,height:360}})===null,false);
for(const definition of catalog.masks){
 const f=fixture(); const before=JSON.stringify(f);
 const op={op:'mask.add',trackId:'main',elementId:'image',maskType:definition.type,elementSize:{width:640,height:360},maskId:'stable-mask'};
 assert.equal(validateOpPayload(op.op,op),null);
 const after=applyVideoEditOps(f,[op]) as any;
 const expected=buildDefaultMaskInstance({maskType:definition.type as any,elementSize:op.elementSize});expected.id='stable-mask';
 assert.deepEqual(after.scenes[0].tracks.main.elements[0].masks,[expected]);
 assert.equal(JSON.stringify(f),before);
 assert.throws(()=>applyVideoEditOps(after,[op]));
 const update={op:'mask.update_params',trackId:'main',elementId:'image',maskId:'stable-mask',patch:{feather:10}};
 assert.equal(validateOpPayload(update.op,update),null);
 const changed=applyVideoEditOps(after,[update]) as any;
 const position=definition.params.find((p:any)=>p.key==='centerX');
 if(position && 'displayMultiplier' in position && position.displayMultiplier===100){
  assert.equal((position as any).admission.unit,"stored");assert.equal((position as any).admission.max,1);assert.equal((position as any).display.max,100);
  const half=(50/(position as any).display.multiplier);assert.equal(half,0.5);assert.equal(validateOpPayload("mask.update_params",{...update,patch:{centerX:half}}),null);
  const fifty=applyVideoEditOps(after,[{...update,patch:{centerX:half}}]) as any;assert.equal(fifty.scenes[0].tracks.main.elements[0].masks[0].params.centerX,0.5);
  const positioned=applyVideoEditOps(after,[{...update,patch:{centerX:0.25}}]) as any;assert.equal(positioned.scenes[0].tracks.main.elements[0].masks[0].params.centerX,0.25);
  assert.throws(()=>applyVideoEditOps(after,[{...update,patch:{centerX:2}}]));
 }
 assert.equal(changed.scenes[0].tracks.main.elements[0].masks[0].params.feather,10);
 assert.throws(()=>applyVideoEditOps(after,[{...update,patch:{feather:Infinity}}]));
 assert.throws(()=>applyVideoEditOps(after,[{...update,patch:{unknown:true}}]));
 assert.throws(()=>applyVideoEditOps(f,[{...op,elementSize:{width:0,height:360}}]));
}
const f=fixture();const before=JSON.stringify(f);
assert.throws(()=>applyVideoEditOps(f,[{op:'media.remove_asset',id:'media'}]));assert.equal(JSON.stringify(f),before);
const removed=applyVideoEditOps(f,[{op:'media.remove_asset',id:'media',cascade:true}]) as any;
assert.equal(removed.mediaAssets.length,0);assert.equal(removed.scenes[0].tracks.main.elements.length,0);assert.equal(JSON.stringify(f),before);
console.log('PASS 9 real mask definitions: typed schema/default parity/params/no source mutation/duplicate+bad dimension+nonfinite+unknown rejection; cascade=true removes references/default orphan rejection. Pure source harness only, not UI/MCP transport or renderer acceptance.');
