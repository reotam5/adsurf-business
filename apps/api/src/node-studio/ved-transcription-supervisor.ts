// Concrete Linux Docker control/receipt source, NOT a qualified deployment.
// Must run under the native flock wrapper, with a fixed digest-pinned image.
// No model download, shell command input, auto-remove, or container restart.
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {constants,fstatSync,lstatSync} from "node:fs";
import {open,mkdir,lstat,chmod} from "node:fs/promises";
import type {QualifiedVedTranscriptionImage} from "./ved-transcription-image-qualification.js";
import {join,resolve} from "node:path";
const exec=promisify(execFile);
export type SupervisorConfig={stage?:"asr"|"composer";root:string;daemonSocket:string;daemonId:string;imageDigest:string;qualificationId:string;modelIdentity:string;modelDirectory:string;memoryBytes:number;cpus:number;pids:number;maxRunSeconds:number};
type Receipt={version:1;jobId:string;claimToken:string;qualificationId:string;name:string;containerId:string|null;phase:"intent"|"create_intent"|"created"|"start_intent"|"running"|"stopping"|"stopped"|"removed";stoppedAt:string|null};
type Inspect={Id:string;Name:string;Config:{Image:string;Labels:Record<string,string>};State:{Running:boolean;Paused:boolean;Restarting:boolean;Status:string;ExitCode:number};HostConfig:{AutoRemove:boolean;RestartPolicy:{Name:string};NetworkMode:string}};
export interface SupervisorIO {
 command(args:string[]):Promise<string>;
 load(path:string):Promise<string|null>;
 store(path:string,text:string):Promise<void>;
}
async function durableWrite(path:string,text:string){
 // Never truncate the only receipt: write temp+fsync+rename.
 const fs=await import("node:fs/promises");const tmp=path+".next";
 const file=await open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600);
 try{await file.writeFile(text);await file.sync();}finally{await file.close();}
 await fs.rename(tmp,path);const directory=await open(resolve(path,".."),constants.O_RDONLY);try{await directory.sync();}finally{await directory.close();}
}
function productionIO(cfg:SupervisorConfig):SupervisorIO{return {
 async command(args){
  const host=["--host",`unix://${cfg.daemonSocket}`];
  const identity=(await exec("docker",[...host,"info","--format","{{.ID}}"],{timeout:10_000,maxBuffer:4096,encoding:"utf8"})).stdout.trim();
  if(identity!==cfg.daemonId)throw new Error("Supervisor daemon identity mismatch");
  return (await exec("docker",[...host,...args],{timeout:65_000,maxBuffer:2*1024*1024,encoding:"utf8"})).stdout;
 },
 async load(path){try{const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{return await file.readFile("utf8");}finally{await file.close();}}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}},
 store:durableWrite,
};}
function uuid(value:string){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw new Error("Invalid claim identity");}
export class DockerTranscriptionSupervisor {
 private readonly inflight=new Map<string,Promise<unknown>>();
 private async withClaim<T>(jobId:string,claimToken:string,fn:()=>Promise<T>):Promise<T>{
  const key=this.key(jobId,claimToken);const previous=this.inflight.get(key)??Promise.resolve();const run=previous.catch(()=>{}).then(fn);this.inflight.set(key,run);
  try{return await run;}finally{if(this.inflight.get(key)===run)this.inflight.delete(key);}
 }
 private constructor(private cfg:SupervisorConfig,private io:SupervisorIO){}
 static async open(cfg:SupervisorConfig):Promise<DockerTranscriptionSupervisor>{
  if(process.platform!=="linux"||process.env.VED_TRANSCRIPTION_LOCK_FD!=="9")throw new Error("Native exclusive supervisor lease is required");
  const fd=fstatSync(9);const disk=lstatSync(join(cfg.root,".supervisor.lock"));
  if(!fd.isFile()||disk.isSymbolicLink()||fd.dev!==disk.dev||fd.ino!==disk.ino)throw new Error("Supervisor lock identity mismatch");
  const root=await lstat(cfg.root);if(!root.isDirectory()||root.isSymbolicLink()||(root.mode&0o077)!==0)throw new Error("Supervisor root must be a private real directory");
  return DockerTranscriptionSupervisor.construct(cfg,productionIO(cfg));
 }
 // Dependency-injected source harness only. Production never selects this
 // branch from environment, HTTP, MCP, DB content or an arbitrary URL.
 static forSourceTest(cfg:SupervisorConfig,io:SupervisorIO){return DockerTranscriptionSupervisor.construct(cfg,io);}
 private static construct(cfg:SupervisorConfig,io:SupervisorIO){
  if(cfg.stage!==undefined&&!(["asr","composer"] as unknown[]).includes(cfg.stage)||!cfg.daemonSocket.startsWith("/")||!cfg.daemonId||cfg.daemonSocket.includes("\0")||!/^sha256:[a-f0-9]{64}$/.test(cfg.imageDigest)||!cfg.qualificationId||!cfg.modelIdentity||!cfg.root.startsWith("/")||!cfg.modelDirectory.startsWith("/")||cfg.root.includes(",")||cfg.modelDirectory.includes(",")||!Number.isSafeInteger(cfg.memoryBytes)||cfg.memoryBytes<128*1024*1024||!Number.isFinite(cfg.cpus)||cfg.cpus<=0||cfg.cpus>8||!Number.isSafeInteger(cfg.pids)||cfg.pids<1||cfg.pids>256||!Number.isFinite(cfg.maxRunSeconds)||cfg.maxRunSeconds<=0||cfg.maxRunSeconds>1800)throw new Error("Unqualified supervisor configuration");
  return new DockerTranscriptionSupervisor(cfg,io);
 }
 private key(jobId:string,claimToken:string){uuid(jobId);uuid(claimToken);return createHash("sha256").update(`${jobId}/${claimToken}/${this.cfg.qualificationId}${this.cfg.stage==="composer"?"/composer":""}`).digest("hex");}
 private path(jobId:string,token:string){return join(this.cfg.root,this.key(jobId,token)+".json");}
 private async receipt(jobId:string,claimToken:string):Promise<Receipt|null>{
  const raw=await this.io.load(this.path(jobId,claimToken));if(raw===null)return null;const row=JSON.parse(raw) as Receipt;
  if(row.version!==1||row.jobId!==jobId||row.claimToken!==claimToken||row.qualificationId!==this.cfg.qualificationId||row.name!=="ved-asr-"+this.key(jobId,claimToken)||!(row.containerId===null||/^[a-f0-9]{64}$/.test(row.containerId)))throw new Error("Supervisor receipt identity mismatch");return row;
 }
 private save(row:Receipt){return this.io.store(this.path(row.jobId,row.claimToken),JSON.stringify(row));}
 private async inspect(row:Receipt):Promise<Inspect|null>{
  // list then inspect avoids interpreting daemon failure as absence.
  const list=(await this.io.command(["container","ls","-a","--no-trunc","--filter",`name=^/${row.name}$`,"--format","{{.ID}}"])).trim();
  if(!list)return null;
  if(!/^[a-f0-9]{64}$/.test(list)||row.containerId&&row.containerId!==list)throw new Error("Container identity changed");
  const [item]=JSON.parse(await this.io.command(["container","inspect",list])) as Inspect[];
  const labels=item?.Config?.Labels;
  if(item.Id!==list||item.Name!=="/"+row.name||item.Config.Image!==this.cfg.imageDigest||labels?.["ved.job"]!==row.jobId||labels?.["ved.claim"]!==row.claimToken||labels?.["ved.qualification"]!==row.qualificationId||item.HostConfig.AutoRemove||item.HostConfig.RestartPolicy.Name!=="no"||item.HostConfig.NetworkMode!=="none")throw new Error("Container provenance/policy mismatch");
  return item;
 }
 assertNativeLease():void{
  if(process.platform!=="linux"||process.env.VED_TRANSCRIPTION_LOCK_FD!=="9")throw new Error("Native exclusive supervisor lease is required");
  const fd=fstatSync(9),disk=lstatSync(join(this.cfg.root,".supervisor.lock")),root=lstatSync(this.cfg.root);
  if(!fd.isFile()||disk.isSymbolicLink()||fd.dev!==disk.dev||fd.ino!==disk.ino||!root.isDirectory()||root.isSymbolicLink()||(root.mode&0o077)!==0)throw new Error("Staging native root/lease identity mismatch");
 }
 claimDirectory(jobId:string,claimToken:string):string{return join(this.cfg.root,this.key(jobId,claimToken));}
 matchesQualifiedImage(image:QualifiedVedTranscriptionImage):boolean{return (this.cfg.stage??"asr")==="asr"&&this.cfg.imageDigest===image.imageDigest&&this.cfg.qualificationId===image.qualificationId&&this.cfg.modelIdentity===image.modelIdentity&&this.cfg.memoryBytes===image.memoryBytes&&this.cfg.cpus===image.cpus&&this.cfg.pids===image.pids&&this.cfg.maxRunSeconds===image.maxRunSeconds;}
 matchesQualifiedComposerImage(image:QualifiedVedTranscriptionImage):boolean{return this.cfg.stage==="composer"&&this.cfg.imageDigest===image.composerImageDigest&&this.cfg.qualificationId===image.qualificationId&&this.cfg.modelIdentity===image.modelIdentity&&this.cfg.memoryBytes===image.composerMemoryBytes&&this.cfg.maxRunSeconds===image.composerMaxRunSeconds&&this.cfg.cpus===image.cpus&&this.cfg.pids===image.pids;}
 async readResult(jobId:string,claimToken:string,maxBytes:number,signal:AbortSignal):Promise<unknown>{
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1024||maxBytes>2_000_000)throw new Error("Unqualified ASR output bound");
  // Deliberately OUTSIDE withClaim: cancellation must not wait behind an
  // inference-length poll. Only immutable exact-ID reads occur here.
  const row=await this.receipt(jobId,claimToken);if(!row?.containerId||!["running","start_intent"].includes(row.phase))throw new Error("No started ASR claim");
  const until=Date.now()+this.cfg.maxRunSeconds*1000;
  while(!signal.aborted&&Date.now()<until){
   const found=await this.inspect(row);if(!found)throw new Error("ASR claim removed before result acquisition");
   if(!found.State.Running&&!found.State.Paused&&!found.State.Restarting&&["exited","dead"].includes(found.State.Status)){
    if(found.State.ExitCode!==0)throw new Error("Contained ASR failed");
    const output=await this.io.command(["container","logs",row.containerId]);
    if(signal.aborted||Buffer.byteLength(output)>maxBytes)throw new Error("ASR result canceled or oversized");
    return JSON.parse(output);
   }
   await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener("abort",done);resolve();};const timer=setTimeout(done,1000);signal.addEventListener("abort",done,{once:true});if(signal.aborted)done();});
  }
  throw new Error("ASR result canceled or expired");
 }
 async create(jobId:string,claimToken:string):Promise<void>{return this.withClaim(jobId,claimToken,()=>this.createOnce(jobId,claimToken));}
 private async createOnce(jobId:string,claimToken:string):Promise<void>{
  if(await this.receipt(jobId,claimToken))throw new Error("Claim already has supervisor lineage; recover, never restart");
  const key=this.key(jobId,claimToken);const dir=join(this.cfg.root,key);
  const row:Receipt={version:1,jobId,claimToken,qualificationId:this.cfg.qualificationId,name:"ved-asr-"+key,containerId:null,phase:"intent",stoppedAt:null};await this.save(row);
  // Durable intent BEFORE mkdir: a crash here cannot strand an unexplained
  // directory or permit an unrecorded create command.
  await mkdir(dir,{recursive:true,mode:0o700});
  if(this.cfg.stage==="composer"){
   // Output mount is separate from immutable /job inputs. Private0700root
   // prevents host peers traversing; stickyoutput permits uid65534 writes.
   const output=join(dir,"output");await mkdir(output,{mode:0o700});const state=await lstat(output);if(!state.isDirectory()||state.isSymbolicLink())throw new Error("Composer output mount invalid");await chmod(output,0o1777);const profile=join(output,"profile");await mkdir(profile,{mode:0o700});await chmod(profile,0o1777);
  }
  row.phase="create_intent";await this.save(row);
  // Create ONLY. Input population and contained image entrypoint are a
  // separately qualified adapter, not a URL/command taken from the job.
  await this.io.command(["container","create","--name",row.name,"--label",`ved.job=${jobId}`,"--label",`ved.claim=${claimToken}`,"--label",`ved.qualification=${row.qualificationId}`,"--network","none","--read-only","--restart","no","--cap-drop","ALL","--security-opt","no-new-privileges","--memory",String(this.cfg.memoryBytes),"--memory-swap",String(this.cfg.memoryBytes),"--cpus",String(this.cfg.cpus),"--pids-limit",String(this.cfg.pids),"--user","65534:65534","--mount",`type=bind,src=${dir},dst=/job,readonly`,...(this.cfg.stage==="composer"?["--mount",`type=bind,src=${join(dir,"output")},dst=/output`]:["--mount",`type=bind,src=${this.cfg.modelDirectory},dst=/model,readonly`]),"--tmpfs",this.cfg.stage==="composer"?"/tmp:rw,noexec,nosuid,size=536870912":"/tmp:rw,noexec,nosuid,size=67108864",this.cfg.imageDigest]);
  const found=await this.inspect(row);if(!found)throw new Error("Created container cannot be verified");row.containerId=found.Id;row.phase="created";await this.save(row);
 }
 async start(jobId:string,claimToken:string):Promise<void>{return this.withClaim(jobId,claimToken,()=>this.startOnce(jobId,claimToken));}
 private async startOnce(jobId:string,claimToken:string):Promise<void>{
  const row=await this.receipt(jobId,claimToken);if(!row||row.phase!=="created"||!row.containerId)throw new Error("Only a new verified claim may start");
  const found=await this.inspect(row);if(!found||found.State.Status!=="created")throw new Error("Container is not new");
  row.phase="start_intent";await this.save(row);await this.io.command(["container","start",row.containerId]);row.phase="running";await this.save(row);
 }
 async stop(jobId:string,claimToken:string):Promise<void>{return this.withClaim(jobId,claimToken,()=>this.stopOnce(jobId,claimToken));}
 private async stopOnce(jobId:string,claimToken:string){
  let row=await this.receipt(jobId,claimToken);
  if(!row){
   // There cannot have been a submitted create under THIS durable protocol:
   // create_intent is fsynced before command invocation. Same-root native
   // flock and per-claim queue exclude an older live command issuer. We
   // still list the exact unique name and refuse an unexpected occupant.
   row={version:1,jobId,claimToken,qualificationId:this.cfg.qualificationId,name:"ved-asr-"+this.key(jobId,claimToken),containerId:null,phase:"intent",stoppedAt:null};
  }
  const found=await this.inspect(row);
  if(!found){
   if(row.phase==="create_intent")throw new Error("Create outcome unresolved; absence cannot drain an in-flight daemon request");
   // For no-submission intent, or a previously exact-ID-bound container,
   // successful absence is safe. Unknown create-intent is NEVER promoted.
   row.phase="removed";row.stoppedAt=new Date().toISOString();await this.save(row);return;
  }
  if(row.phase==="removed")throw new Error("Claim name occupied after terminal removal");
  row.containerId=found.Id;row.phase="stopping";await this.save(row);
  if(found.State.Running||found.State.Paused||found.State.Restarting){if(found.State.Paused)await this.io.command(["container","unpause",found.Id]);await this.io.command(["container","kill","--signal","KILL",found.Id]);}
  const after=await this.inspect(row);
  if(!after||after.State.Running||after.State.Paused||after.State.Restarting||!["exited","dead","created"].includes(after.State.Status))throw new Error("Container stop not confirmed");
  row.phase="stopped";row.stoppedAt=new Date().toISOString();await this.save(row);
  // Non-force exact-ID removal is the irreversible boundary: a competing
  // restart makes rm fail, never grants a false stop proof. No --force.
  await this.io.command(["container","rm",after.Id]);
  if(await this.inspect(row))throw new Error("Container removal not confirmed");
  row.phase="removed";await this.save(row);
 }
 async confirmStopped(jobId:string,claimToken:string):Promise<boolean>{return this.withClaim(jobId,claimToken,()=>this.confirmStoppedOnce(jobId,claimToken));}
 private async confirmStoppedOnce(jobId:string,claimToken:string):Promise<boolean>{
  try{
   await this.stopOnce(jobId,claimToken);
   const proof=await this.receipt(jobId,claimToken);if(!proof?.stoppedAt||proof.phase!=="removed")return false;
   return await this.inspect(proof)===null;
  }catch{return false;}
 }
}
