import{validateSceneSpecSheets}from'./spec-sheet-gate.js';
import {current,getNode,staleReasons,type StudioDocument}from'./domain.js';
// A queued item can become stale after the scheduler releases the project lock.
// Run before each new paid stage, never just before applying a result.
export function validateProductionPreflight(doc:StudioDocument,input:{nodeId:string;nodeVersion:number;dependencies?:Record<string,number>;references?:{nodeId:string;version:number}[];productionId?:string},parents:{state:string;output:any}[]){
 if(input.productionId&&!parents.some(p=>p.output?.id===input.productionId&&p.state==='active'))throw new Error('Production is not active; no new provider request submitted');
 const node=getNode(doc,input.nodeId);if(node.currentVersion!==input.nodeVersion||staleReasons(doc,node).length)throw new Error('Planned item changed; no new provider request submitted');
 for(const[id,v]of Object.entries(input.dependencies??{})){const n=getNode(doc,id);if(n.currentVersion!==v||n.approvedVersion!==v||staleReasons(doc,n).length)throw new Error('Production dependency changed; no new provider request submitted')}
 for(const r of input.references??[]){const n=getNode(doc,r.nodeId);if(n.currentVersion!==r.version||n.approvedVersion!==r.version&&n.id!==node.id)throw new Error('Production reference changed; no new provider request submitted')}
 if(node.kind==='storyboard'||node.kind==='clip')validateSceneSpecSheets(doc,node.id);
 return current(node);
}
