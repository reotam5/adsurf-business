import {fenceVedAccountMutation} from "../ved-account-deletion-fence.js";
import {and,eq,inArray,sql} from "drizzle-orm";
import {db} from "../../db/index.js";
import {studioVideoEditProjects,studioWorkflows,studioVedTranscriptionJobs as jobs,studioVedTranscriptionPins as pins} from "../../db/node-studio-schema.js";
import {requireNotSuspended,type SessionUser} from "../access.js";
import type {StudioAppDeps} from "./deps.js";
import {StudioError} from "../types.js";
import {gateVideoEdit,buildRenderSnapshot,editVideoEdit,getVideoEdit} from "./video-edit.js";
import {fencedVedRenderAuthorization} from "../ved-render-authorization.js";
import {lockGraphAssetReferences} from "../graph-asset-references.js";
import {vedDocumentAssetIds} from "../ved-document-refs.js";
import {vedDocumentDurationSeconds} from "opencut-core/platform/ved-render-bounds.js";
import {verifyOwnedFontPins} from "./ved-fonts.js";
import {parseVedTranscriptionLanguage,transcriptionResultToSubtitleOp,validateVedTranscriptionResult,type VedTranscriptionResult} from "opencut-core/platform/transcription-jobs.js";

type Job=typeof jobs.$inferSelect;
const active=["queued","running","cancel_requested"];
const error=(status:number,code:string,message:string)=>new StudioError(status,code,message);
function dto(job:Job){return {jobId:job.id,status:job.status,inputVersion:job.inputVersion,inputEditRevision:job.inputEditRevision,sceneId:job.sceneId,requestedLanguage:job.language,result:job.status==="succeeded"?job.result:null,resultDisposition:job.resultDisposition,errorCode:job.errorCode,errorMessage:job.errorMessage,createdAt:job.createdAt,finishedAt:job.finishedAt};}
async function owned(q:any,user:SessionUser,workflowId:string,nodeId:string,jobId:string,lock=false):Promise<Job>{
 const query=q.select().from(jobs).where(and(eq(jobs.id,jobId),eq(jobs.userId,user.id),eq(jobs.workflowId,workflowId),eq(jobs.nodeId,nodeId)));
 const [job]=await(lock?query.for("update"):query);
 if(!job)throw error(404,"not_found","字幕ジョブが見つかりません。");return job;
}
async function project(q:any,workflowId:string,nodeId:string,lock=false){const query=q.select().from(studioVideoEditProjects).where(and(eq(studioVideoEditProjects.workflowId,workflowId),eq(studioVideoEditProjects.nodeId,nodeId)));return (await(lock?query.for("update"):query))[0];}
// Recovery never purchases/edits/runs: ownership, suspension, active-workflow
// and node checks remain; a lapsed license cannot strand owned work or pins.
async function recoveryGate(q:any,user:SessionUser,workflowId:string,nodeId:string,lock=false,nonExecutingRecovery=false){
 if(!nonExecutingRecovery)await requireNotSuspended(user.id);
 if(lock){await fenceVedAccountMutation(q,user.id);await lockGraphAssetReferences(q,user.id,workflowId,[]);}
 const [workflow]=await q.select().from(studioWorkflows).where(eq(studioWorkflows.id,workflowId));
 if(!workflow)throw error(404,"not_found","ワークフローが見つかりません。");
 if(workflow.ownerId!==user.id)throw error(403,"forbidden","自分の字幕処理のみ管理できます。");
 // Moderation suspension cannot strand cancellation/discard; owner recovery
 // makes no edit, execution, asset disclosure or new model request.
 if(!(workflow.graph as any)?.nodes?.some((node:any)=>node.id===nodeId&&node.data?.kind==="video_edit"))throw error(404,"not_found","動画編集ノードが見つかりません。");
}
async function jobFence(tx:any,user:SessionUser,_deps:StudioAppDeps,workflowId:string,nodeId:string,_job:Job){await recoveryGate(tx,user,workflowId,nodeId,true,true);}
export async function startVedTranscription(user:SessionUser,deps:StudioAppDeps,workflowId:string,nodeId:string,body:{requestId?:unknown;expectedVersion?:unknown;expectedEditRevision?:unknown;sceneId?:unknown;language?:unknown}){
 await gateVideoEdit(user,deps,workflowId,nodeId,true);
 if(typeof body.requestId!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.requestId) || !Number.isSafeInteger(body.expectedVersion) || typeof body.expectedEditRevision!=="string" || typeof body.sceneId!=="string")throw error(400,"invalid_request","requestId、保存済みリビジョンとシーンが必要です。");
 let language;try{language=parseVedTranscriptionLanguage(body.language);}catch{throw error(400,"invalid_request","サポートされていない言語です。");}
 // Explicit qualification injection only. No env flag can download a model or
 // spawn an arbitrary command. The deployed composition root has NO runtime
 // until contained audio+ASR packaging and measured resources are qualified.
 const runtime=deps.vedTranscriptionRuntime;
 if(!runtime?.qualificationId || !runtime.multilingual || runtime.sampleRate!==16000 || !Number.isFinite(runtime.maxRunSeconds) || runtime.maxRunSeconds<=0 || runtime.maxRunSeconds>1800)throw error(503,"transcription_runtime_unqualified","字幕エンジンは検証中です。編集内容は変更されていません。");
 const requestedLanguage=language;
 return db.transaction(async(tx:any)=>{
  await fenceVedAccountMutation(tx,user.id);
  const before=await project(tx,workflowId,nodeId);
  const refs=vedDocumentAssetIds(before?.document);
  await fencedVedRenderAuthorization(tx,deps,{userId:user.id,workflowId,nodeId,assetIds:refs});
  const row=await project(tx,workflowId,nodeId,true);
  if(!row)throw error(404,"not_found","保存済みプロジェクトが必要です。");
  const lockedRefs=vedDocumentAssetIds(row.document);
  if(refs.length!==lockedRefs.length || lockedRefs.some(id=>!refs.includes(id)))throw error(409,"reference_changed","参照が更新されました。再試行してください。");
  const [prior]=await tx.select().from(jobs).where(and(eq(jobs.userId,user.id),eq(jobs.requestId,body.requestId as string)));
  if(prior){if(prior.workflowId!==workflowId || prior.nodeId!==nodeId || prior.inputVersion!==body.expectedVersion || prior.inputEditRevision!==body.expectedEditRevision || prior.sceneId!==body.sceneId || prior.language!==requestedLanguage)throw error(409,"request_id_conflict","requestId は別の要求に使用されています。");return dto(prior);}
  if(row.version!==body.expectedVersion || row.editRevision!==body.expectedEditRevision){const drift=error(409,"transcription_revision_drift","編集が更新されています。保存を確認して再試行してください。");Object.assign(drift,{currentVersion:row.version,currentEditRevision:row.editRevision});throw drift;}
  const document=row.document as any;
  if(document.currentSceneId!==body.sceneId || !document.scenes?.some((s:any)=>s.id===body.sceneId))throw error(409,"transcription_scene_changed","アクティブシーンが変更されています。");
  const open=await tx.select({status:jobs.status}).from(jobs).where(and(eq(jobs.userId,user.id),eq(jobs.resultDisposition,"pending")));
  if(open.length>=16)throw error(429,"transcription_results_full","保持中の字幕結果を適用または破棄してください。");
  const same=await tx.select({id:jobs.id}).from(jobs).where(and(eq(jobs.workflowId,workflowId),eq(jobs.nodeId,nodeId),inArray(jobs.status,active)));
  if(same.length)throw error(409,"job_in_flight","このノードの字幕処理は実行中です。");
  const duration=vedDocumentDurationSeconds({scenes:document.scenes.filter((s:any)=>s.id===body.sceneId)});
  if(!Number.isFinite(runtime.maxDurationSeconds) || runtime.maxDurationSeconds<=0 || duration===null || duration<=0 || duration>runtime.maxDurationSeconds)throw error(400,"transcription_duration_bound","シーンの長さが検証済みエンジンの上限を超えています。");
  const snapshot=await buildRenderSnapshot(tx,user,row);
  await verifyOwnedFontPins(tx,user.id,snapshot.document);
  const [created]=await tx.insert(jobs).values({userId:user.id,workflowId,nodeId,projectId:row.id,requestId:body.requestId,inputVersion:row.version,inputEditRevision:row.editRevision,sceneId:body.sceneId,language:requestedLanguage,runtimeQualificationId:runtime.qualificationId,inputSnapshot:{...snapshot,sceneId:body.sceneId,modelIdentity:runtime.modelIdentity,sampleRate:16000,maxDurationSeconds:runtime.maxDurationSeconds,maxRunSeconds:runtime.maxRunSeconds}}).onConflictDoNothing({target:[jobs.userId,jobs.requestId]}).returning();
  if(!created){const [replayed]=await tx.select().from(jobs).where(and(eq(jobs.userId,user.id),eq(jobs.requestId,body.requestId as string)));if(!replayed)throw error(409,"request_id_conflict","字幕要求が競合しました。再試行してください。");if(replayed.workflowId!==workflowId||replayed.nodeId!==nodeId||replayed.inputVersion!==body.expectedVersion||replayed.inputEditRevision!==body.expectedEditRevision||replayed.sceneId!==body.sceneId||replayed.language!==requestedLanguage)throw error(409,"request_id_conflict","requestId は別の要求に使用されています。");return dto(replayed);}
  const job=created;
  const pinRows=refs.map(refId=>({jobId:job.id,kind:"asset",refId}));
  for(const face of document.fonts??[])for(const font of face.assets??[])if(font.contentId)pinRows.push({jobId:job.id,kind:"font",refId:font.contentId});
  if(pinRows.length)await tx.insert(pins).values(pinRows).onConflictDoNothing();
  return dto(job);
 });
}
export async function getVedTranscription(user:SessionUser,_deps:StudioAppDeps,workflowId:string,nodeId:string,jobId:string){await recoveryGate(db,user,workflowId,nodeId);return dto(await owned(db,user,workflowId,nodeId,jobId));}
export async function cancelVedTranscription(user:SessionUser,deps:StudioAppDeps,workflowId:string,nodeId:string,jobId:string){
 await recoveryGate(db,user,workflowId,nodeId,false,true);const before=await owned(db,user,workflowId,nodeId,jobId);
 return db.transaction(async(tx:any)=>{await jobFence(tx,user,deps,workflowId,nodeId,before);const job=await owned(tx,user,workflowId,nodeId,jobId,true);
  if(job.status==="queued"){const [updated]=await tx.update(jobs).set({status:"canceled",finishedAt:new Date()}).where(eq(jobs.id,job.id)).returning();await tx.delete(pins).where(eq(pins.jobId,job.id));return dto(updated);}
  if(job.status==="running"){const [updated]=await tx.update(jobs).set({status:"cancel_requested"}).where(eq(jobs.id,job.id)).returning();return dto(updated);}
  return dto(job); // terminal and repeated cancel are truthful, never reset
 });
}
export async function discardVedTranscription(user:SessionUser,deps:StudioAppDeps,workflowId:string,nodeId:string,jobId:string){
 await recoveryGate(db,user,workflowId,nodeId,false,true);const before=await owned(db,user,workflowId,nodeId,jobId);
 return db.transaction(async(tx:any)=>{await jobFence(tx,user,deps,workflowId,nodeId,before);const job=await owned(tx,user,workflowId,nodeId,jobId,true);
  if(active.includes(job.status))throw error(409,"job_in_flight","実行中の処理をキャンセルしてから結果を破棄してください。");
  if(!["succeeded","failed","canceled"].includes(job.status))throw error(409,"transcription_state_unverified","字幕処理の停止状態を確認できません。参照は保持されています。");
  if(!["pending","applied","discarded"].includes(job.resultDisposition))throw error(409,"transcription_state_unverified","字幕結果の状態を確認できません。参照は保持されています。");
  if(job.resultDisposition!=="pending")return dto(job);
  const [updated]=await tx.update(jobs).set({resultDisposition:"discarded"}).where(eq(jobs.id,job.id)).returning();await tx.delete(pins).where(eq(pins.jobId,job.id));return dto(updated);
 });
}
export async function applyVedTranscription(user:SessionUser,deps:StudioAppDeps,workflowId:string,nodeId:string,jobId:string,body:{expectedVersion?:unknown;expectedHistoryHead?:unknown}){
 await gateVideoEdit(user,deps,workflowId,nodeId,true);const job=await owned(db,user,workflowId,nodeId,jobId);
 if(job.resultDisposition==="applied")return {job:dto(job),edit:await getVideoEdit(user,deps,workflowId,nodeId),replayed:true};
 if(job.status!=="succeeded" || job.resultDisposition!=="pending" || !job.result)throw error(409,"transcription_result_unavailable","適用できる字幕結果がありません。");
 if(body.expectedVersion!==job.inputVersion)throw error(409,"transcription_revision_drift","元の編集リビジョンと一致しません。結果は保持されています。");
 const maxDuration=(job.inputSnapshot as {maxDurationSeconds?:number}).maxDurationSeconds;
 if(typeof maxDuration!=="number" || !validateVedTranscriptionResult(job.result,maxDuration) || (job.result as VedTranscriptionResult).requestedLanguage!==job.language)throw error(409,"transcription_result_invalid","字幕結果を検証できません。編集内容は変更されていません。");
 if(!(job.result as VedTranscriptionResult).segments.some(segment=>segment.text.trim()&&segment.end>segment.start))throw error(422,"transcription_no_speech","音声が見つからないため字幕を追加できません。結果を破棄できます。");
 const op=transcriptionResultToSubtitleOp(job.result as VedTranscriptionResult);
 // SAME save transaction/admission/history, including the job lock and pin
 // release. A concurrent duplicate either observes applied or conflicts;
 // an interrupted response cannot duplicate captions. No second bespoke save.
 const edit=await editVideoEdit(user,deps,workflowId,nodeId,{ops:[op],expectedVersion:body.expectedVersion,expectedHistoryHead:body.expectedHistoryHead,expectedEditRevision:job.inputEditRevision},{
  before:async(tx:any,row:any)=>{const current=await owned(tx,user,workflowId,nodeId,jobId,true);if(current.status!=="succeeded" || current.resultDisposition!=="pending" || row?.document?.currentSceneId!==current.sceneId)throw error(409,"transcription_result_conflict","字幕結果またはシーンが変更されています。結果は保持されています。");},
  after:async(tx:any)=>{await tx.update(jobs).set({resultDisposition:"applied"}).where(eq(jobs.id,jobId));await tx.delete(pins).where(eq(pins.jobId,jobId));},
 });
 return {job:dto({...job,resultDisposition:"applied"}),edit,replayed:false};
}

export async function listVedTranscriptions(user:SessionUser,_deps:StudioAppDeps,workflowId:string,nodeId:string){
 await recoveryGate(db,user,workflowId,nodeId);
 const rows=await db.select().from(jobs).where(and(eq(jobs.userId,user.id),eq(jobs.workflowId,workflowId),eq(jobs.nodeId,nodeId),eq(jobs.resultDisposition,"pending")));
 return {jobs:rows.map(dto)};
}

// Nonexecuting account recovery. No transcript, snapshot, asset, font or URL data.
export function minimalVedTranscriptionRecovery(job:{jobId:string;status:string;resultDisposition:string}){
 return {jobId:job.jobId,status:job.status,resultDisposition:job.resultDisposition};
}
export async function listAccountVedTranscriptionRecovery(user:SessionUser,body:{afterJobId?:string}={}){
 return db.transaction(async(tx:any)=>{
  await fenceVedAccountMutation(tx,user.id);
  let cursor: {id:string;createdAt:Date}|undefined;
  if(body.afterJobId){
   [cursor]=await tx.select({id:jobs.id,createdAt:jobs.createdAt}).from(jobs).where(and(eq(jobs.id,body.afterJobId),eq(jobs.userId,user.id))).limit(1);
   if(!cursor)throw error(404,"recovery_cursor_unavailable","一覧を再読み込みしてください。");
  }
  const rows=await tx.select({jobId:jobs.id,workflowId:jobs.workflowId,nodeId:jobs.nodeId,status:jobs.status,resultDisposition:jobs.resultDisposition})
   .from(jobs).where(and(eq(jobs.userId,user.id),sql`(${jobs.status} IS NULL OR ${jobs.status} NOT IN ('succeeded','failed','canceled') OR ${jobs.resultDisposition} IS NULL OR ${jobs.resultDisposition} NOT IN ('applied','discarded'))`,
    ...(cursor?[sql`(${jobs.createdAt},${jobs.id})>(${cursor.createdAt},${cursor.id}::uuid)`]:[])))
   .orderBy(jobs.createdAt,jobs.id).limit(65);
  return {jobs:rows.slice(0,64),hasMore:rows.length>64,nextCursor:rows.length>64?rows[63].jobId:null};
 });
}
