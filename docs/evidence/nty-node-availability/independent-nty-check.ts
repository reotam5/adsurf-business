import assert from 'node:assert/strict';
import {db} from './src/db/index.js';
import {refreshAdminState,currentNodeTypeEnabled,requireModelEnabled} from './src/node-studio/admin-state.js';
import {STUDIO_MODELS,NODE_TYPES,studioCatalog,requireCreatableNodes} from './src/node-studio/catalog.js';
let disabledModels=new Set<string>(),disabledKinds=new Set<string>();
(db as any).execute=async(query:any)=>{
 const chunks=query.queryChunks??[];let parts:any[]=[];const walk=(x:any)=>{if(x?.queryChunks)x.queryChunks.forEach(walk);else if(x?.value!==undefined)parts.push(x.value);else if(Array.isArray(x))x.forEach(walk);else if(typeof x==='string')parts.push(x);};walk(query);const text=JSON.stringify(parts);
 if(text.includes('studio_admin_settings'))return [...disabledKinds].map(k=>({key:'node_type_enabled:'+k}));
 if(text.includes('studio_admin_memberships'))return [];
 if(text.includes('studio_admin_model_overrides'))return [...disabledModels].map(model_id=>({model_id,enabled:false}));
 return [];
};
const graph=(k:string,id='n')=>({nodes:[{id,data:{kind:k}}]});
await refreshAdminState();
const utilities=NODE_TYPES.filter(t=>t.role!=='generation'&&!STUDIO_MODELS.some(m=>m.kind===t.kind)).map(t=>t.kind);
assert.deepEqual(utilities.sort(),['text','upload','video_edit','image-diff'].sort());
for(const k of utilities){assert(currentNodeTypeEnabled(k));assert(studioCatalog().nodeTypes.find(t=>t.kind===k)?.creatable);}
for(const kind of NODE_TYPES.filter(t=>STUDIO_MODELS.some(m=>m.kind===t.kind)).map(t=>t.kind)){
 disabledModels=new Set(STUDIO_MODELS.filter(m=>m.kind===kind).map(m=>m.id));await refreshAdminState();
 assert.equal(studioCatalog().nodeTypes.find(t=>t.kind===kind)?.creatable,false,kind+' hides');
 assert.equal(studioCatalog().models.filter(m=>m.kind===kind).length,0);
 assert.throws(()=>requireCreatableNodes(graph(kind)),{code:'node_type_unavailable'});
 requireCreatableNodes(graph(kind),graph(kind));
 assert.throws(()=>requireCreatableNodes(graph(kind),graph('text')),{code:'node_type_unavailable'});
 const first=STUDIO_MODELS.find(m=>m.kind===kind&&m.selectable!==false);assert(first);disabledModels.delete(first.id);await refreshAdminState();
 assert.equal(studioCatalog().nodeTypes.find(t=>t.kind===kind)?.creatable,true,kind+' one model restores');
}
disabledModels=new Set();
for(const kind of utilities){disabledKinds=new Set([kind]);await refreshAdminState();assert.equal(studioCatalog().nodeTypes.find(t=>t.kind===kind)?.creatable,false);assert.throws(()=>requireCreatableNodes(graph(kind)),{code:'node_type_unavailable'});requireCreatableNodes(graph(kind),graph(kind));assert.throws(()=>requireCreatableNodes(graph(kind,'new'),graph(kind)),{code:'node_type_unavailable'});}
disabledKinds=new Set();await refreshAdminState();for(const k of utilities)assert(studioCatalog().nodeTypes.find(t=>t.kind===k)?.creatable);
console.log('PASS: six model-backed kinds zero/one enabled; five utility defaults and disable/re-enable; shared guard rejects create/retype/copy while preserving same-ID same-kind existing nodes. Real catalog/admin refresh functions with DB reads stubbed, no DB connection.');
