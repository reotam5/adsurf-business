import assert from 'node:assert/strict';
import {CommandManager} from '../../packages/opencut-core/src/core/managers/commands.ts';
let value=0;let tracks:any={main:{id:'main',type:'video',elements:[]},overlay:[],audio:[]};
const fake:any={selection:{getSnapshot:()=>({}),applySelectionPatch:()=>({}),restoreSnapshot:()=>{}},scenes:{getActiveSceneOrNull:()=>({tracks})},timeline:{updateTracks:(t:any)=>{tracks=t}}};
const manager=new CommandManager(fake);fake.command=manager;
const inner:any={execute(){value++},undo(){value--},redo(){return this.execute()}};
const outer:any={execute(){manager.execute({command:inner});value+=10},undo(){value-=11},redo(){return this.execute()}};
manager.execute({command:outer});assert.equal(value,11);manager.undo();assert.equal(value,0);assert.equal(manager.canUndo(),false);assert.equal(manager.canRedo(),true);manager.redo();assert.equal(value,11);manager.undo();assert.equal(value,0);assert.equal(manager.canUndo(),false);
manager.setSessionFreeze({freeze:()=>false});assert.throws(()=>manager.push({command:inner}));assert.equal(manager.canUndo(),false);
manager.setSessionFreeze({freeze:null});manager.executeInternal({command:inner});assert.equal(value,1);assert.equal(manager.canUndo(),false);
console.log('PASS source command boundary: nested execute and redo create one undo step; frozen push rejected; internal rollback creates no user-history entry. Not durable history or UI acceptance.');

// Actual ripple algorithm, not a stub: deleting the first clip shifts the second.
const clip=(id:string,startTime:number)=>({id,type:'image',name:id,mediaId:id,startTime,duration:120000,trimStart:0,trimEnd:0,params:{}});
tracks={main:{id:'main',type:'video',elements:[clip('a',0),clip('b',120000)]},overlay:[],audio:[]};
manager.clear(); manager.isRippleEnabled=true;
const original=structuredClone(tracks);
const deletion:any={execute(){tracks={...tracks,main:{...tracks.main,elements:tracks.main.elements.filter((e:any)=>e.id!=='a')}}},undo(){tracks=structuredClone(original)},redo(){this.execute()}};
manager.execute({command:deletion});assert.equal(tracks.main.elements[0].id,'b');assert.equal(tracks.main.elements[0].startTime,0);
manager.undo();assert.deepEqual(tracks,original);manager.redo();assert.equal(tracks.main.elements[0].startTime,0);manager.undo();assert.deepEqual(tracks,original);
console.log('PASS actual ripple-delete -> undo -> redo -> undo restores both removed and downstream-shifted clips. Source-only, not UI/durable acceptance.');

manager.isRippleEnabled=false;manager.clear();let grouped=0;
const step=(n:number):any=>({execute(){grouped+=n},undo(){grouped-=n},redo(){this.execute()}});
manager.executeGroup({run:()=>{manager.execute({command:step(1)});manager.execute({command:step(10)});}});
assert.equal(grouped,11);manager.undo();assert.equal(grouped,0);assert.equal(manager.canUndo(),false);manager.redo();assert.equal(grouped,11);manager.undo();assert.equal(grouped,0);
assert.throws(()=>manager.executeGroup({run:()=>{manager.execute({command:step(3)});throw new Error('Synthetic placement failure')}}));assert.equal(grouped,0);assert.equal(manager.canUndo(),false);
console.log('PASS synchronous group one local undo/redo, partial synchronous failure rolls back captured children, no await-scoped executionDepth.');
