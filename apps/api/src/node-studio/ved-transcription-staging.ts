// Concrete filesystem source. Uninstalled; requires a branded reviewed image
// and the same native-exclusive supervisor. No model/browser/process launch.
import {constants} from "node:fs";
import {open,rename,link,unlink,readdir,rmdir} from "node:fs/promises";
import {dirname,join,basename} from "node:path";
import {randomUUID} from "node:crypto";
import {spoolTranscriptionWav} from "./ved-transcription-audio-sink.js";
import {qualifiedVedTranscriptionRequest,type QualifiedVedTranscriptionImage} from "./ved-transcription-image-qualification.js";
import type {DockerTranscriptionSupervisor} from "./ved-transcription-supervisor.js";
import type {QualifiedAsrStaging} from "./ved-transcription-engine.js";
type Claim={jobId:string;claimToken:string};type Receipt=Claim&{qualificationId:string;phase:"writing"|"prepared"|"closed"|"cleaned"};
const queues=new Map<string,Promise<unknown>>();
export function createFixedClaimAsrStaging(image:QualifiedVedTranscriptionImage,supervisor:DockerTranscriptionSupervisor):QualifiedAsrStaging{
 supervisor.assertNativeLease();qualifiedVedTranscriptionRequest(image,"auto");if(!supervisor.matchesQualifiedImage(image))throw new Error("Staging supervisor differs from reviewed image");
 const paths=(claim:Claim)=>{const directory=supervisor.claimDirectory(claim.jobId,claim.claimToken);return {directory,receipt:directory+".stage.json"};};
 async function serial<T>(claim:Claim,fn:()=>Promise<T>):Promise<T>{supervisor.assertNativeLease();const key=paths(claim).directory;const previous=queues.get(key)??Promise.resolve();const next=previous.catch(()=>{}).then(fn);queues.set(key,next);try{return await next;}finally{if(queues.get(key)===next)queues.delete(key);}}
 async function syncDirectory(path:string){const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await fd.sync();}finally{await fd.close();}}
 async function load(claim:Claim):Promise<Receipt|null>{try{const fd=await open(paths(claim).receipt,constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await fd.stat();if(!stat.isFile()||stat.size>4096)throw new Error("Invalid staging receipt");const row=JSON.parse(await fd.readFile("utf8")) as Receipt;if(row.jobId!==claim.jobId||row.claimToken!==claim.claimToken||row.qualificationId!==image.qualificationId||!["writing","prepared","closed","cleaned"].includes(row.phase))throw new Error("Staging lineage mismatch");return row;}finally{await fd.close();}}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}}
 async function save(claim:Claim,phase:Receipt["phase"]){const target=paths(claim).receipt;const temporary=target+"."+randomUUID()+".pending";const fd=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{try{await fd.writeFile(JSON.stringify({...claim,qualificationId:image.qualificationId,phase}));await fd.sync();}finally{await fd.close();}await rename(temporary,target);await syncDirectory(dirname(target));}finally{await unlink(temporary).catch(()=>{});}}
 async function fenced(claim:Claim):Promise<boolean>{try{const fd=await open(paths(claim).receipt+".closed",constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await fd.stat();if(!stat.isFile()||stat.size>4096)throw new Error("Invalid staging close fence");const marker=JSON.parse(await fd.readFile("utf8"));if(marker.jobId!==claim.jobId||marker.claimToken!==claim.claimToken||marker.qualificationId!==image.qualificationId)throw new Error("Staging close fence mismatch");return true;}finally{await fd.close();}}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error;}}
 async function closeFence(claim:Claim){const target=paths(claim).receipt+".closed",temp=target+"."+randomUUID()+".pending";const fd=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{try{await fd.writeFile(JSON.stringify({...claim,qualificationId:image.qualificationId}));await fd.sync();}finally{await fd.close();}try{await link(temp,target);}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;if(!await fenced(claim))throw error;}await syncDirectory(dirname(target));}finally{await unlink(temp).catch(()=>{});}}
 async function cleanupReceiptTemps(claim:Claim):Promise<boolean>{const {directory}=paths(claim);const parent=dirname(directory),prefix=basename(directory)+".stage.json.";const names=(await readdir(parent)).filter(name=>name.startsWith(prefix)&&name!==prefix+"closed");if(names.some(name=>!/^(closed\.)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pending$/.test(name.slice(prefix.length))))return false;for(const name of names)await unlink(join(parent,name));await syncDirectory(parent);return true;}
 async function readable(path:string,mode:number){const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await fd.stat();if(!stat.isFile())throw new Error("Staging input is not regular");await fd.chmod(mode);await fd.sync();}finally{await fd.close();}}
 return {
 async stage(input){return serial(input,async()=>{
  if(await fenced(input)||await load(input))throw new Error("Staging claim already has lineage; close/recover, never replay");
  if(input.signal.aborted)throw new Error("Staging canceled");
  const {directory}=paths(input);await save(input,"writing");
  // Compositor owns creation of this exact claim directory and source file.
  // Open the directory itself, refusing a symlink before changing its mode.
  const dir=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await dir.chmod(0o755);await dir.sync();}finally{await dir.close();}
  const fd=await open(join(directory,"audio-source.wav"),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const stat=await fd.stat();if(!stat.isFile()||stat.size!==input.artifact.bytes||!Number.isSafeInteger(input.artifact.bytes)||input.artifact.bytes<44||input.artifact.bytes>64*1024*1024||!/^[a-f0-9]{64}$/.test(input.artifact.sha256))throw new Error("Staging source identity invalid");
   async function* body(){let offset=0;while(offset<stat.size){if(input.signal.aborted)throw new Error("Staging canceled");const bytes=Buffer.alloc(Math.min(64*1024,stat.size-offset));const read=await fd.read(bytes,0,bytes.length,offset);if(!read.bytesRead)throw new Error("Staging source truncated");offset+=read.bytesRead;yield bytes.subarray(0,read.bytesRead);}}
   const result=await spoolTranscriptionWav(body(),join(directory,"audio.wav"),{maxDurationSeconds:image.maxDurationSeconds,maxBytes:64*1024*1024,signal:input.signal});
   const after=await fd.stat();if(result.bytes!==input.artifact.bytes||result.sha256!==input.artifact.sha256||stat.dev!==after.dev||stat.ino!==after.ino||stat.size!==after.size||stat.mtimeMs!==after.mtimeMs||stat.ctimeMs!==after.ctimeMs)throw new Error("Staging source changed or hash mismatch");
  }finally{await fd.close();}
  const request=qualifiedVedTranscriptionRequest(image,input.request.language);
  // Reconstruct again from the reviewed image, not arbitrary request fields.
  if(JSON.stringify(request)!==JSON.stringify(input.request)||input.signal.aborted)throw new Error("Staging request identity changed/canceled");
  const bytes=Buffer.from(JSON.stringify(request));if(bytes.length>16*1024)throw new Error("Staging request exceeds bound");
  const file=await open(join(directory,"request.json"),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
  await readable(join(directory,"audio.wav"),0o444);await readable(join(directory,"request.json"),0o444);await syncDirectory(directory);
  if(input.signal.aborted||await fenced(input))throw new Error("Staging canceled/closed");await save(input,"prepared");
 });},
 async closeClaim(claim){supervisor.assertNativeLease();await closeFence(claim);return serial(claim,async()=>{const row=await load(claim);if(row?.phase!=="cleaned")await save(claim,"closed");});},
 async confirmStopped(claim){return serial(claim,async()=>{const row=await load(claim);return await fenced(claim)&&(row?.phase==="closed"||row?.phase==="cleaned");});},
 async cleanupClaim(claim){return serial(claim,async()=>{
  const row=await load(claim);if(!await fenced(claim))return false;if(row?.phase==="cleaned"){try{const fd=await open(paths(claim).directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await fd.close();return false;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}return cleanupReceiptTemps(claim);}if(row?.phase!=="closed")return false;
  const {directory}=paths(claim);let names:string[];try{const dir=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await dir.close();names=await readdir(directory);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;if(!await cleanupReceiptTemps(claim))return false;await save(claim,"cleaned");return true;}
  // Exact owned filenames only. Unexpected content wedges rather than deleting
  // somebody else's files. Never recursive rm or a broad glob cleanup.
  const owned=/^(audio-source\.wav|audio\.wav|request\.json)(\.[a-f0-9-]{36}\.pending)?$/;
  if(names.some(name=>!owned.test(name)))return false;
  for(const name of names)await unlink(join(directory,name));await rmdir(directory);await syncDirectory(dirname(directory));if(!await cleanupReceiptTemps(claim))return false;await save(claim,"cleaned");return true;
 });},
 };
}
