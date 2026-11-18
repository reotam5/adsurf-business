// Adapter orchestration source only. No construction, timer or listener is
// installed by import. No reviewed image currently resolves, so no production
// caller can obtain the branded image required here. Composition/staging need
// their own concrete, independently qualified implementations before wiring.
import type {QualifiedTranscriptionEngine,ContainedTranscriptionRun} from "./ved-transcription-worker.js";
import {qualifiedVedTranscriptionRequest,type QualifiedVedTranscriptionImage} from "./ved-transcription-image-qualification.js";
import type {DockerTranscriptionSupervisor} from "./ved-transcription-supervisor.js";
type Claim={jobId:string;claimToken:string};
export interface QualifiedCompositionStage {
 // Must irreversibly close the same durable old-token lineage even if start
 // is pending or never returned. Mere in-memory abort/PID absence is invalid.
 start(input:Claim&{snapshot:unknown;signal:AbortSignal}):Promise<{artifact:Promise<{bytes:number;sha256:string}>}>;
 closeClaim(claim:Claim):Promise<void>;
 confirmStopped(claim:Claim):Promise<boolean>;
}
export interface QualifiedAsrStaging {
 // closeClaim stops/fences writers only, retaining immutable inputs until
 // composer + writer + ASR supervisor all prove old-token cessation.
 // cleanupClaim runs ONLY after all stop proofs and returns positive proof
 // of claim input/temp cleanup, not just an accepted unlink request.
 cleanupClaim(claim:Claim):Promise<boolean>;
 // Derive the claim directory internally, no caller path/URL. Reconcile an
 // existing published/unacknowledged file by actual bytes/hash+qualification,
 // never overwrite or issue a new token. Validate canonical audio and stage
 // the exact server request plus audio readably for container uid65534.
 closeClaim(claim:Claim):Promise<void>;
 confirmStopped(claim:Claim):Promise<boolean>;
 stage(input:Claim&{artifact:{bytes:number;sha256:string};request:ReturnType<typeof qualifiedVedTranscriptionRequest>;signal:AbortSignal}):Promise<void>;
}
export function createQualifiedTranscriptionEngine(image:QualifiedVedTranscriptionImage,supervisor:DockerTranscriptionSupervisor,composition:QualifiedCompositionStage,staging:QualifiedAsrStaging):QualifiedTranscriptionEngine{
 // Runtime brand check, not just a TypeScript structural cast.
 qualifiedVedTranscriptionRequest(image,"auto");
 if(!supervisor.matchesQualifiedImage(image))throw new Error("Supervisor differs from reviewed ASR image/resources");
 return {qualificationId:image.qualificationId,modelIdentity:image.modelIdentity,maxRunSeconds:image.maxRunSeconds,
 async confirmStopped(jobId,claimToken){const claim={jobId,claimToken};try{await Promise.all([composition.closeClaim(claim),staging.closeClaim(claim),supervisor.stop(jobId,claimToken)]);const proofs=await Promise.all([composition.confirmStopped(claim),staging.confirmStopped(claim),supervisor.confirmStopped(jobId,claimToken)]);return proofs.every(Boolean)&&await staging.cleanupClaim(claim);}catch{return false;}},
 async start(input):Promise<ContainedTranscriptionRun>{
  const claim={jobId:input.jobId,claimToken:input.claimToken};const abort=new AbortController();let closing:Promise<void>|undefined;let resolveStopped!:()=>void;
  const stopped=new Promise<void>(resolve=>{resolveStopped=resolve;});
  const stop=():Promise<void>=>{
   abort.abort();if(closing)return closing;
   closing=(async()=>{
    // Both stage supervisors must provide positive old-token proof. Cleanup
    // promise settlement is never used as a substitute for either proof.
    const cleanup=await Promise.allSettled([composition.closeClaim(claim),staging.closeClaim(claim),supervisor.stop(claim.jobId,claim.claimToken)]);
    if(cleanup.some(result=>result.status==="rejected"))throw new Error("Transcription stage cleanup failed");
    const proofs=await Promise.all([composition.confirmStopped(claim),staging.confirmStopped(claim),supervisor.confirmStopped(claim.jobId,claim.claimToken)]);
    if(!proofs.every(Boolean))throw new Error("Transcription stop proof refused");
    if(!await staging.cleanupClaim(claim))throw new Error("Transcription input cleanup proof refused");
    resolveStopped();
   })().catch(error=>{closing=undefined;throw error;});return closing;
  };
  const active=()=>{if(abort.signal.aborted)throw new Error("Transcription claim closed");};
  // Schedule heavy work AFTER returning a handle to the worker. Every slow
  // boundary is followed by the irreversible local close check. Concrete
  // composition.closeClaim must also prevent a pending remote start reviving.
  const execute=async()=>{
   active();const run=await composition.start({...claim,snapshot:input.snapshot,signal:abort.signal});active();
   const artifact=await run.artifact;active();
   await composition.closeClaim(claim);if(!await composition.confirmStopped(claim))throw new Error("Composition stop proof refused");active();
   await staging.stage({...claim,artifact,request:qualifiedVedTranscriptionRequest(image,input.language),signal:abort.signal});active();
   await supervisor.create(claim.jobId,claim.claimToken);active();
   await supervisor.start(claim.jobId,claim.claimToken);active();
   return supervisor.readResult(claim.jobId,claim.claimToken,image.maxResultBytes,abort.signal);
  };
  const result=new Promise<unknown>((resolve,reject)=>{setTimeout(()=>{void execute().then(resolve,reject);},0);});
  // Observe early rejection without changing the promise returned to worker.
  void result.catch(()=>{});
  return {result,stop,stopped};
 }};
}
