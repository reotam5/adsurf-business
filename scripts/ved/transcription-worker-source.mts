// Actual orchestration source, transpiled with TypeScript. Only its external
// DB/authorization/containment dependencies are fake. No DB/model/process runs.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import ts from "typescript";
import {validateVedTranscriptionResult} from "../../packages/opencut-core/src/platform/transcription-jobs.js";
const path="apps/api/src/node-studio/ved-transcription-worker.ts";
const source=readFileSync(path,"utf8");
let compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^import[\s\S]*?;\n/gm,"").replace(/export (async )?function/g,"$1function").replace(/export \{\};?/g,"");
const jobs=Object.fromEntries(["id","userId","workflowId","nodeId","status","createdAt","claimToken","leaseExpiresAt","inputSnapshot","language","runtimeQualificationId"].map(key=>[key,key]));
const pins={jobId:"jobId"};
let rows:any[]=[];let pinRows:any[]=[];let stopped=false;let authorizeFailure:any=null;let authorized=0;let light=0;
class StudioError extends Error{constructor(public statusCode:number,public code:string,message:string){super(message);}}
const and=(...predicates:any[])=>(row:any)=>predicates.every(fn=>fn(row));
const eq=(key:string,value:any)=>(row:any)=>row[key]===value;
const lt=(key:string,value:any)=>(row:any)=>row[key]<value;
const inArray=(key:string,values:any[])=>(row:any)=>values.includes(row[key]);
const sql=(_strings:TemplateStringsArray,...values:any[])=>(row:any)=>row[values[0]]>new Date();
function query(kind:string,table:any,projection?:any){let predicate=()=>true;let limit=Infinity;let changes:any={};const q:any={
 from(value:any){table=value;return q;},where(value:any){predicate=value;return q;},for(){return q;},orderBy(){return q;},limit(value:number){limit=value;return q;},set(value:any){changes=value;return q;},returning(value?:any){projection=value;return q;},
 then(resolve:any,reject:any){try{const data=table===pins?pinRows:rows;const found=data.filter(predicate).slice(0,limit);if(kind==="update")for(const row of found)Object.assign(row,changes);if(kind==="delete"){if(table===pins)pinRows=data.filter(row=>!found.includes(row));else rows=data.filter(row=>!found.includes(row));}const result=found.map(row=>projection?Object.fromEntries(Object.entries(projection).map(([name,key])=>[name,row[key as string]])):{...row});return Promise.resolve(result).then(resolve,reject);}catch(e){return Promise.reject(e).then(resolve,reject);}}
 };return q;}
const db:any={select:(projection?:any)=>query("select",jobs,projection),update:(table:any)=>query("update",table),delete:(table:any)=>query("delete",table),transaction:async(fn:any)=>fn(db)};
const fence=async()=>{authorized++;if(authorizeFailure)throw authorizeFailure;};
const lightFence=async()=>{light++;};
const names=["claimVedTranscription","heartbeatVedTranscription","publishVedTranscription","recoverStoppedVedTranscriptions","runClaimedVedTranscription","tickVedTranscriptionWorker"];
const api=new Function("randomUUID","and","eq","inArray","lt","sql","db","jobs","pins","fencedVedRenderAuthorization","lockGraphAssetReferences","vedDocumentAssetIds","validateVedTranscriptionResult","StudioError",compiled+`;return {${names.join(",")}};`)(randomUUID,and,eq,inArray,lt,sql,db,jobs,pins,fence,lightFence,()=>[],validateVedTranscriptionResult,StudioError);
const runtime={qualificationId:"qualified-test-only",modelIdentity:"fake-no-model",multilingual:true,sampleRate:16000,maxDurationSeconds:10,maxRunSeconds:20};
const deps={billing:{},vedTranscriptionRuntime:runtime};
const result={text:"こんにちは",segments:[{text:"こんにちは",start:0,end:1}],requestedLanguage:"ja",detectedLanguage:"ja"};
const engine:any={...runtime,confirmStopped:async()=>stopped,start:()=>{throw new Error("not configured in this test");}};
function reset(status="running"){stopped=false;authorizeFailure=null;authorized=0;light=0;rows=[{id:"job1",userId:"user1",workflowId:"wf1",nodeId:"node1",runtimeQualificationId:runtime.qualificationId,inputSnapshot:{document:{},maxDurationSeconds:10,modelIdentity:runtime.modelIdentity,maxRunSeconds:20},status,language:"ja",claimToken:status==="queued"?null:"claim1",leaseExpiresAt:status==="queued"?null:new Date(Date.now()+60_000),resultDisposition:"pending"}];pinRows=[{jobId:"job1",refId:"asset1"}];return {...rows[0]};}
// Positive stop proof is mandatory: no terminal mutation/pin deletion from a
// mere result, timeout, expired lease, or counterfeited old claim.
let job=reset();assert.equal(await api.publishVedTranscription(job,deps,engine,{result}),false);assert.equal(rows[0].status,"running");assert.equal(pinRows.length,1);
stopped=true;assert.equal(await api.publishVedTranscription(job,deps,engine,{result}),true);assert.equal(rows[0].status,"succeeded");assert.equal(pinRows.length,1);assert.equal(rows[0].claimToken,null);assert.equal(authorized,1);
job=reset();stopped=true;assert.equal(await api.publishVedTranscription(job,deps,engine,{result:{...result,segments:[{text:"bad",start:NaN,end:1}]}}),true);assert.equal(rows[0].status,"failed");assert.equal(pinRows.length,0);
job=reset();stopped=true;rows[0].status="cancel_requested";assert.equal(await api.publishVedTranscription(job,deps,engine,{result}),true);assert.equal(rows[0].status,"canceled");assert.equal(pinRows.length,0);
job=reset();stopped=true;rows[0].claimToken="newer-claim";assert.equal(await api.publishVedTranscription(job,deps,engine,{result}),false);assert.equal(pinRows.length,1);
job=reset();rows[0].leaseExpiresAt=new Date(Date.now()-1000);assert.equal(await api.heartbeatVedTranscription(job),"lost");assert.ok(rows[0].leaseExpiresAt.getTime()<Date.now());assert.equal(await api.recoverStoppedVedTranscriptions(deps,engine),0);assert.equal(pinRows.length,1);stopped=true;assert.equal(await api.recoverStoppedVedTranscriptions(deps,engine),1);assert.equal(rows[0].status,"failed");assert.equal(pinRows.length,0);
job=reset();stopped=true;authorizeFailure=new StudioError(403,"forbidden","denied");assert.equal(await api.publishVedTranscription(job,deps,engine,{result}),true);assert.equal(rows[0].errorCode,"transcription_authority_lost");assert.equal(pinRows.length,0);
job=reset("queued");const claimed=await api.claimVedTranscription(deps,engine);assert.equal(claimed.status,"running");assert.ok(claimed.claimToken);assert.equal(pinRows.length,1);
reset("queued");rows[0].inputSnapshot.modelIdentity="old-runtime";assert.equal(await api.claimVedTranscription(deps,engine),null);assert.equal(rows[0].errorCode,"transcription_runtime_changed");assert.equal(pinRows.length,0);
// Actual runner cancellation: heartbeat sees cancel, stop rejects the result,
// stopped proof precedes terminal publication. Fake containment only.
job=reset();rows[0].status="cancel_requested";let stopCalls=0;let rejectResult:any;const pending=new Promise((_,reject)=>{rejectResult=reject;});let acknowledge:any;const cleanup=new Promise<void>(resolve=>{acknowledge=resolve;});
engine.start=()=>({result:pending,stop:async()=>{stopCalls++;rejectResult(new Error("aborted"));stopped=true;acknowledge();},stopped:cleanup});
await api.runClaimedVedTranscription(job,deps,engine);assert.equal(rows[0].status,"canceled");assert.equal(pinRows.length,0);assert.ok(stopCalls>=1);
job=reset();engine.start=()=>({result:Promise.reject(new Error("engine failed")),stop:async()=>{throw new Error("stop unconfirmed");},stopped:Promise.resolve()});
await assert.rejects(()=>api.runClaimedVedTranscription(job,deps,engine),/stop unconfirmed/);assert.equal(rows[0].status,"running");assert.equal(pinRows.length,1);
console.log("TRANSCRIPTION_WORKER_ACTUAL_SOURCE_SYNTHETIC_PASS",createHash("sha256").update(source).digest("hex"),"stop-proof refusal, success-retention, invalid/failure/cancel atomicity, stale-token/lease refusal, dead-worker recovery, authority loss, runtime drift, runner cancellation; fake DB/auth/engine, no runtime acceptance");
