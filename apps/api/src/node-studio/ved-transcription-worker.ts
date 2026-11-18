import {assertVedIncrementalSchemaReady} from "./ved-schema-readiness.js";
import {fenceVedAccountMutation} from "./ved-account-deletion-fence.js";
// Orchestration only. Deployment must supply a separately qualified contained
// composition+ASR adapter. This module cannot download a model or spawn a URL.
import {randomUUID} from "node:crypto";
import {and,eq,inArray,lt,sql} from "drizzle-orm";
import {db} from "../db/index.js";
import {studioVedTranscriptionJobs as jobs,studioVedTranscriptionPins as pins} from "../db/node-studio-schema.js";
import type {StudioAppDeps} from "./app/deps.js";
import {fencedVedRenderAuthorization} from "./ved-render-authorization.js";
import {lockGraphAssetReferences} from "./graph-asset-references.js";
import {vedDocumentAssetIds} from "./ved-document-refs.js";
import {validateVedTranscriptionResult,type VedTranscriptionResult} from "opencut-core/platform/transcription-jobs.js";
import {StudioError} from "./types.js";

type Job=typeof jobs.$inferSelect;
const LEASE_MS=60_000;
const HEARTBEAT_MS=10_000;
export interface ContainedTranscriptionRun {
 // Result settlement is NOT proof of process cleanup. stopped settles ONLY
 // after child/process tree termination and input handles/temp cleanup.
 result:Promise<unknown>;
 stop():Promise<void>;
 stopped:Promise<void>;
}
export interface QualifiedTranscriptionEngine {
 qualificationId:string;
 modelIdentity:string;
 maxRunSeconds:number;
 // Engine accepts only the server-built immutable owned snapshot, never a
 // caller URL/command/path. Adapter owns mono16k composition and ASR task.
 start(input:{jobId:string;claimToken:string;snapshot:unknown;language:string;task:"transcribe"}):Promise<ContainedTranscriptionRun>;
 // Positive evidence from the sole containment supervisor, NOT a timeout,
 // missing heartbeat, or PID-existence guess. False keeps all refs pinned.
 confirmStopped(jobId:string,claimToken:string):Promise<boolean>;
}
async function rowLock(tx:any,id:string):Promise<Job|null>{const [job]=await tx.select().from(jobs).where(eq(jobs.id,id)).for("update");return job??null;}
async function fence(tx:any,job:Job,deps:StudioAppDeps,authorize:boolean){
 await fenceVedAccountMutation(tx,job.userId);
 if(authorize)await fencedVedRenderAuthorization(tx,deps,{userId:job.userId,workflowId:job.workflowId,nodeId:job.nodeId,assetIds:vedDocumentAssetIds((job.inputSnapshot as any)?.document)});
 else await lockGraphAssetReferences(tx,job.userId,job.workflowId,[]);
}
function snapshotMatches(job:Job,engine:QualifiedTranscriptionEngine){return (job.inputSnapshot as any)?.maxRunSeconds===engine.maxRunSeconds&&job.runtimeQualificationId===engine.qualificationId&&(job.inputSnapshot as any)?.modelIdentity===engine.modelIdentity;}
async function settle(tx:any,job:Job,status:"succeeded"|"failed"|"canceled",result:VedTranscriptionResult|null,errorCode:string|null){
 await tx.update(jobs).set({status,result,errorCode,errorMessage:errorCode?"字幕処理を完了できませんでした。結果を破棄して再実行できます。":null,finishedAt:new Date(),claimToken:null,leaseExpiresAt:null}).where(eq(jobs.id,job.id));
 // Succeeded results are still owned pending artifacts. Keep their exact
 // input pins for application/discard. Failed/canceled have no replay input.
 if(status!=="succeeded")await tx.delete(pins).where(eq(pins.jobId,job.id));
}
export async function claimVedTranscription(deps:StudioAppDeps,engine:QualifiedTranscriptionEngine):Promise<Job|null>{
 await assertVedIncrementalSchemaReady(db);
 if(deps.vedTranscriptionRuntime?.qualificationId!==engine.qualificationId||deps.vedTranscriptionRuntime.modelIdentity!==engine.modelIdentity)return null;
 const candidates=await db.select().from(jobs).where(eq(jobs.status,"queued")).orderBy(jobs.createdAt).limit(8);
 for(const before of candidates){
  try{const claimed=await db.transaction(async(tx:any)=>{
   await fence(tx,before,deps,true);const job=await rowLock(tx,before.id);
   if(!job||job.status!=="queued")return null;
   if(!snapshotMatches(job,engine)){await settle(tx,job,"failed",null,"transcription_runtime_changed");return null;}
   const [claimed]=await tx.update(jobs).set({status:"running",claimToken:randomUUID(),leaseExpiresAt:new Date(Date.now()+LEASE_MS),startedAt:new Date()}).where(and(eq(jobs.id,job.id),eq(jobs.status,"queued"))).returning();return claimed??null;
  });if(claimed)return claimed;}catch(error){
   // Only definitive authorization/admission rejection is terminal. DB or
   // billing transport failures leave queued input/pins intact for retry.
   if(!(error instanceof StudioError)||![400,403,404].includes(error.statusCode)){
    // Bounded candidate scan: one billing/reference transient must not block
    // all other owners. Never mutate this candidate or label it failed.
    console.warn("ved_transcription_candidate_retry",before.id);continue;
   }
   await db.transaction(async(tx:any)=>{await fence(tx,before,deps,false);const job=await rowLock(tx,before.id);if(job?.status==="queued")await settle(tx,job,"failed",null,"transcription_input_unavailable");});
  }
 }
 return null;
}
export async function heartbeatVedTranscription(job:Job):Promise<"running"|"cancel_requested"|"lost">{
 const [current]=await db.update(jobs).set({leaseExpiresAt:new Date(Date.now()+LEASE_MS)}).where(and(eq(jobs.id,job.id),eq(jobs.claimToken,job.claimToken!),inArray(jobs.status,["running","cancel_requested"]),sql`${jobs.leaseExpiresAt}>now()`)).returning({status:jobs.status});
 return current?.status==="running"?"running":current?.status==="cancel_requested"?"cancel_requested":"lost";
}
async function retireStoppedClaim(job:Job,deps:StudioAppDeps,engine:QualifiedTranscriptionEngine,code:string):Promise<boolean>{
 if(!job.claimToken||!await engine.confirmStopped(job.id,job.claimToken))return false;
 return db.transaction(async(tx:any)=>{await fence(tx,job,deps,false);const current=await rowLock(tx,job.id);
  if(!current||current.claimToken!==job.claimToken||!["running","cancel_requested"].includes(current.status))return false;
  await settle(tx,current,current.status==="cancel_requested"?"canceled":"failed",null,current.status==="cancel_requested"?null:code);return true;
 });
}
export async function publishVedTranscription(job:Job,deps:StudioAppDeps,engine:QualifiedTranscriptionEngine,outcome:{result?:unknown;errorCode?:string;canceled?:boolean}):Promise<boolean>{
 // Caller MUST have awaited contained.stopped before publication, even on
 // engine error. Database publication alone never proves child cleanup.
 if(!job.claimToken||!await engine.confirmStopped(job.id,job.claimToken))return false;
 return db.transaction(async(tx:any)=>{
  await fence(tx,job,deps,false);const current=await rowLock(tx,job.id);
  if(!current||current.claimToken!==job.claimToken||!current.leaseExpiresAt||current.leaseExpiresAt.getTime()<=Date.now()||!["running","cancel_requested"].includes(current.status))return false;
  if(current.status==="cancel_requested"||outcome.canceled){await settle(tx,current,"canceled",null,null);return true;}
  const limit=(current.inputSnapshot as any)?.maxDurationSeconds;
  if(outcome.errorCode||!snapshotMatches(current,engine)||!validateVedTranscriptionResult(outcome.result,limit)||outcome.result.requestedLanguage!==current.language){await settle(tx,current,"failed",null,outcome.errorCode??"transcription_result_invalid");return true;}
  // Authorization must precede workflow/job locks in the shared global
  // order. Success uses its own fully authorized transaction below.
  return false;
 }).then(async settled=>{
  if(settled||outcome.errorCode||outcome.canceled)return settled;
  return db.transaction(async(tx:any)=>{
   await fence(tx,job,deps,true);const current=await rowLock(tx,job.id);
   if(!current||current.claimToken!==job.claimToken||!current.leaseExpiresAt||current.leaseExpiresAt.getTime()<=Date.now()||!["running","cancel_requested"].includes(current.status))return false;
   if(current.status==="cancel_requested"){await settle(tx,current,"canceled",null,null);return true;}
   const limit=(current.inputSnapshot as any)?.maxDurationSeconds;
   if(!snapshotMatches(current,engine)||!validateVedTranscriptionResult(outcome.result,limit)||outcome.result.requestedLanguage!==current.language){await settle(tx,current,"failed",null,"transcription_result_invalid");return true;}
   await settle(tx,current,"succeeded",outcome.result,null);return true;
  }).catch(async error=>{
   if(error instanceof StudioError&&[400,403,404].includes(error.statusCode))return retireStoppedClaim(job,deps,engine,"transcription_authority_lost");
   throw error; // transient transport/DB failure: preserve for stopped recovery
  });
 });
}
export async function recoverStoppedVedTranscriptions(deps:StudioAppDeps,engine:QualifiedTranscriptionEngine):Promise<number>{
 await assertVedIncrementalSchemaReady(db);
 const expired=await db.select().from(jobs).where(and(inArray(jobs.status,["running","cancel_requested"]),lt(jobs.leaseExpiresAt,new Date()))).limit(16);let count=0;
 for(const before of expired){if(!before.claimToken||!snapshotMatches(before,engine)||!await engine.confirmStopped(before.id,before.claimToken))continue;
  await db.transaction(async(tx:any)=>{await fence(tx,before,deps,false);const current=await rowLock(tx,before.id);if(!current||current.claimToken!==before.claimToken||!current.leaseExpiresAt||current.leaseExpiresAt.getTime()>Date.now()||!["running","cancel_requested"].includes(current.status))return;
   await settle(tx,current,current.status==="cancel_requested"?"canceled":"failed",null,current.status==="cancel_requested"?null:"transcription_worker_stopped");count++;
  });
 }return count;
}
export async function runClaimedVedTranscription(job:Job,deps:StudioAppDeps,engine:QualifiedTranscriptionEngine):Promise<void>{
 if(!Number.isFinite(engine.maxRunSeconds)||engine.maxRunSeconds<=0||engine.maxRunSeconds>1800)throw new Error("Unqualified execution deadline");
 if(!job.claimToken||!snapshotMatches(job,engine))throw new Error("Claim/runtime identity mismatch");
 let run:ContainedTranscriptionRun|undefined;let canceled=false;let lost=false;let stopping=false;let timer:ReturnType<typeof setTimeout>|undefined;let deadline:ReturnType<typeof setTimeout>|undefined;let timedOut=false;
 const beat=async()=>{try{const state=await heartbeatVedTranscription(job);if(state!=="running"){canceled=state==="cancel_requested";lost=state==="lost";await run?.stop().catch(()=>{lost=true;});return;}}catch{lost=true;await run?.stop().catch(()=>{lost=true;});return;}if(!stopping)timer=setTimeout(()=>void beat(),HEARTBEAT_MS);};
 // Start contract must return the containment handle before launching slow
 // model initialization so cancellation/heartbeat never wait on model load.
 try{
  run=await engine.start({jobId:job.id,claimToken:job.claimToken,snapshot:job.inputSnapshot,language:job.language,task:"transcribe"});
  const tick=setTimeout(()=>void beat(),0);timer=tick;
  deadline=setTimeout(()=>{timedOut=true;void run?.stop().catch(()=>{lost=true;});},engine.maxRunSeconds*1000);
  let result:unknown;let failure=false;
  try{result=await run.result;}catch{failure=true;}
  await run.stop();await run.stopped;
  // Keep heartbeat alive through cleanup AND publication authorization/DB
  // latency. It still refuses extension once expired; never resurrects.
  clearTimeout(deadline);
  if(!lost){const published=await publishVedTranscription(job,deps,engine,{result,...(failure||timedOut?{errorCode:timedOut?"transcription_timeout":"transcription_engine_failed"}:{}),canceled});if(!published)await retireStoppedClaim(job,deps,engine,"transcription_lease_lost");}
  else await retireStoppedClaim(job,deps,engine,"transcription_lease_lost");
 }finally{
  stopping=true;clearTimeout(timer);clearTimeout(deadline);
  // Stop rejection must NOT publish/release pins. Supervisor recovery owns
  // the escape once it has actual positive stopped proof.
  if(run){await run.stop();await run.stopped;}
 }
}

// Concrete worker entrypoint composes this bounded tick with its qualified
// singleton containment supervisor. No timer/runtime is installed by import.
let tickRunning=false;
export async function tickVedTranscriptionWorker(deps:StudioAppDeps,engine:QualifiedTranscriptionEngine):Promise<boolean>{
 if(tickRunning)return false;tickRunning=true;
 try{await recoverStoppedVedTranscriptions(deps,engine);const job=await claimVedTranscription(deps,engine);if(!job)return false;await runClaimedVedTranscription(job,deps,engine);return true;}
 finally{tickRunning=false;}
}
