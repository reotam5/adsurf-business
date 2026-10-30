import{createHash}from'node:crypto';
import{beginPanelRepair,recordPanelSubmission,finishPanelReview,type PanelManifest}from'./panel-repair.js';
export type PanelExecutionScope={manifestHash:string;slotId:string;requestId:string;maxRepairs:1;maxProviderCredits:number};
export const panelManifestHash=(m:PanelManifest)=>createHash('sha256').update(JSON.stringify({sourceHash:m.sourceHash,maxRepairs:m.maxRepairs,slots:m.slots.map(s=>({id:s.id,sourceHash:s.sourceHash,assetId:s.assetId,sha256:s.sha256,state:s.state,issues:s.issues}))})).digest('hex');
export type PanelCheckpoint={scope:PanelExecutionScope;artifact?:unknown;authorCredits?:number;providerTaskId?:string;imageCredits?:number;assetId?:string;sha256?:string;reviewCredits?:number;phase?:string;authorBoundary?:boolean;reviewBoundary?:boolean;settled?:boolean};
// Caller must verify signed scope and reserve credits before entry. This executor
// has no account/provider imports. Adapters own paid-call receipts and live checks.
export async function executePanelRepair(input:{manifest:PanelManifest;checkpoint:PanelCheckpoint;save:()=>Promise<void>;preflight:()=>Promise<void>;author:()=>Promise<{artifact:unknown;credits:number}>;submit:(artifact:unknown,requestId:string)=>Promise<string>;poll:(providerTaskId:string)=>Promise<{state:'pending'}|{state:'success';assetId:string;sha256:string;credits:number}>;review:(assetId:string)=>Promise<{passed:boolean;issues:string[];credits:number}>;settle:(actualCredits:number)=>Promise<void>}){
 const{manifest:m,checkpoint:c}=input;const slot=m.slots.find(s=>s.id===c.scope.slotId);if(!slot)throw Error('Missing panel');
 if(c.settled)return{state:slot.state};
 const actual=()=>Number(c.authorCredits??0)+Number(c.imageCredits??0)+Number(c.reviewCredits??0);
 if(!c.phase){if(panelManifestHash(m)!==c.scope.manifestHash||c.scope.maxRepairs!==1||c.scope.maxProviderCredits<=0)throw Error('Panel quote scope changed');await input.preflight();const result=beginPanelRepair(m,slot.id,m.sourceHash,c.scope.requestId);if(result.blocked)return{state:'blocked'};c.phase='authoring';await input.save();}
 if(!c.artifact){if(c.authorBoundary)throw Error('Uncertain panel author call; reconcile before retry');await input.preflight();c.authorBoundary=true;await input.save();const r=await input.author();c.artifact=r.artifact;c.authorCredits=r.credits;c.phase='authored';await input.save();}
 if(actual()>c.scope.maxProviderCredits)throw Error('Panel provider cap exceeded; stop and reconcile');
 if(!c.providerTaskId){if(c.phase==='submitting')throw Error('Uncertain panel submission; reconcile before retry');await input.preflight();c.phase='submitting';await input.save();c.providerTaskId=await input.submit(c.artifact,c.scope.requestId);recordPanelSubmission(m,slot.id,c.scope.requestId,c.providerTaskId);c.phase='generating';await input.save();}
 if(!c.assetId){const r=await input.poll(c.providerTaskId);if(r.state==='pending')return{state:'pending'};c.assetId=r.assetId;c.sha256=r.sha256;c.imageCredits=r.credits;c.phase='inspecting';await input.save();}
 if(actual()>c.scope.maxProviderCredits)throw Error('Panel provider cap exceeded; stop and reconcile');
 if(c.phase==='inspecting'){if(c.reviewBoundary)throw Error('Uncertain panel review call; reconcile before retry');await input.preflight();c.reviewBoundary=true;await input.save();const r=await input.review(c.assetId);c.reviewCredits=r.credits;finishPanelReview(m,slot.id,{assetId:c.assetId,sha256:c.sha256!,passed:r.passed,issues:r.issues});c.phase='reviewed';await input.save();}
 if(!Number.isFinite(actual())||actual()>c.scope.maxProviderCredits)throw Error('Panel provider cap exceeded; stop and reconcile');
 await input.settle(actual());c.settled=true;await input.save();return{state:slot.state};
}
