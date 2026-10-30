// A panel is immutable once passed. A new source revision needs a new manifest.
export type PanelSlot={id:string;sourceHash:string;assetId?:string;sha256?:string;state:'unverified'|'passed'|'failed'|'repairing'|'blocked';attempts:number;issues:string[];submission?:{requestId:string;providerTaskId?:string;uncertain:boolean}};
export type PanelManifest={sourceHash:string;maxRepairs:number;slots:PanelSlot[]};
export function beginPanelRepair(manifest:PanelManifest,slotId:string,sourceHash:string,requestId:string){
 if(!Number.isInteger(manifest.maxRepairs)||manifest.maxRepairs<0||manifest.maxRepairs>1)throw Error('Unsupported panel repair bound');
 if(manifest.sourceHash!==sourceHash)throw Error('Source changed; new manifest required');
 const slot=manifest.slots.find(s=>s.id===slotId);if(!slot||slot.sourceHash!==sourceHash)throw Error('Panel source missing or changed');
 if(slot.state==='passed')throw Error('Passing panel frozen');
 if(slot.submission)throw Error('Prior submission must be reconciled, never resubmitted');
 if(slot.state!=='failed'||!slot.issues.length)throw Error('Evidence-backed failed panel required');
 if(slot.attempts>=manifest.maxRepairs){slot.state='blocked';return{blocked:true as const};}
 slot.attempts++;slot.state='repairing';slot.submission={requestId,uncertain:true};return{blocked:false as const,slot:structuredClone(slot)};
}
export function recordPanelSubmission(manifest:PanelManifest,slotId:string,requestId:string,providerTaskId:string){const slot=manifest.slots.find(s=>s.id===slotId);if(!slot?.submission||slot.submission.requestId!==requestId||slot.submission.providerTaskId&&slot.submission.providerTaskId!==providerTaskId)throw Error('Submission mismatch');slot.submission.providerTaskId=providerTaskId;slot.submission.uncertain=false;}
export function finishPanelReview(manifest:PanelManifest,slotId:string,result:{assetId:string;sha256:string;passed:boolean;issues:string[]}){
 const slot=manifest.slots.find(s=>s.id===slotId);if(!slot||slot.state==='passed'||slot.state!=='repairing'||!slot.submission?.providerTaskId||slot.submission.uncertain)throw Error('Panel not ready for inspected result');
 if(!result.sha256||!result.assetId||result.passed&&result.issues.length||!result.passed&&!result.issues.length)throw Error('Invalid pixel review');
 slot.assetId=result.assetId;slot.sha256=result.sha256;slot.issues=[...result.issues];slot.state=result.passed?'passed':slot.attempts>=manifest.maxRepairs?'blocked':'failed';
 // Keep provider receipt after completion for audit and duplicate prevention.
}
