import {current,staleReasons,type StudioDocument} from './domain.js';
// Read-only journey context. Never creates work, grants approval, or spends.
export function creationJourney(doc:StudioDocument){
 const nodes=doc.nodes.map(n=>({id:n.id,kind:n.kind,version:n.currentVersion,title:current(n).content.title,approved:n.approvedVersion===n.currentVersion,stale:staleReasons(doc,n).length>0,hasMedia:!!(current(n).content.assetId||current(n).content.generationId)}));
 const clips=nodes.filter(n=>n.kind==='clip'),composition=doc.nodes.find(n=>n.kind==='composition'&&current(n).content.composition?.segments.length&&!staleReasons(doc,n).length);
 const pending=nodes.filter(n=>!n.approved||n.stale);
 return {mode:'chat-led' as const,readyEditId:composition?.id??null,canPlanFirstCut:clips.length>0&&clips.every(n=>n.approved&&!n.stale&&n.hasMedia),pendingReview:pending,approvedNodes:nodes.filter(n=>n.approved&&!n.stale),principle:'The agent chooses needed resources from the selected story. Optional kinds are not a mandatory checklist. Review and continue inside chat. Never auto-spend or invent finished media.'};
}
export function recordGenerationResult(doc:StudioDocument,input:{taskId:string;nodeId:string;kind:'image'|'video'}){
 if(doc.messages.some(m=>m.id===`result:${input.taskId}`))return;
 const node=doc.nodes.find(n=>n.id===input.nodeId);if(!node)return;
 doc.messages.push({id:`result:${input.taskId}`,role:'assistant',createdAt:new Date().toISOString(),text:`${input.kind==='video'?'シーン動画':'画像'}「${current(node).content.title}」ができました。このチャットで確認できます。修正したい場合は、変えたい点を教えてください。`,creationActions:[{type:'review',nodeId:node.id,version:node.currentVersion,label:'生成結果を確認'}]});
}
