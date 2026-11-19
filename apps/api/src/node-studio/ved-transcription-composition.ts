// Concrete two-supervisor composition source. Uninstalled, registry EMPTY.
// Persistent composer stop receipts intentionally outlive claim file cleanup.
import {inspectOrCleanComposerProfile} from "./ved-transcription-profile.js";
import {constants} from "node:fs";
import {open,mkdir,readdir,unlink,rmdir} from "node:fs/promises";
import {dirname,join} from "node:path";
import {populateOwnedComposerInputs} from "./ved-transcription-owned-inputs.js";
import {spoolTranscriptionWav} from "./ved-transcription-audio-sink.js";
import {qualifiedVedTranscriptionRequest,type QualifiedVedTranscriptionImage} from "./ved-transcription-image-qualification.js";
import type {DockerTranscriptionSupervisor} from "./ved-transcription-supervisor.js";
import type {QualifiedCompositionStage} from "./ved-transcription-engine.js";
type Claim={jobId:string;claimToken:string};type Live={abort:AbortController;work:Promise<{bytes:number;sha256:string}>;closing?:Promise<void>};
const live=new Map<string,Live>();
export function createContainedCompositionStage(image:QualifiedVedTranscriptionImage,composer:DockerTranscriptionSupervisor,asr:DockerTranscriptionSupervisor):QualifiedCompositionStage{
 qualifiedVedTranscriptionRequest(image,"auto");composer.assertNativeLease();asr.assertNativeLease();if(!composer.matchesQualifiedComposerImage(image)||!asr.matchesQualifiedImage(image))throw new Error("Composition supervisors differ from reviewed stages");
 const key=(claim:Claim)=>composer.claimDirectory(claim.jobId,claim.claimToken);
 async function exists(path:string){try{const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{if(!(await fd.stat()).isFile())throw new Error("Composer fence is not regular");return true;}finally{await fd.close();}}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error;}}
 async function closeFence(claim:Claim){composer.assertNativeLease();const path=key(claim)+".compose.closed";let fd;try{fd=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);await fd.writeFile(JSON.stringify({...claim,qualificationId:image.qualificationId}));await fd.sync();}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}finally{await fd?.close();}const parent=await open(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await parent.sync();}finally{await parent.close();}}
 async function cleanup(claim:Claim):Promise<boolean>{const directory=key(claim);let names:string[];try{const fd=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await fd.close();names=await readdir(directory);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return true;throw error;}if(names.some(name=>!["inputs","output","composition.json"].includes(name)))return false;
  // Validate the WHOLE tree before unlinking any exact owned file. No recursive
  // deletion, symlink traversal, foreign name or broad glob is accepted.
  const groups:Array<{path:string;names:string[]}>=[];
  for(const name of ["inputs","output"]){if(!names.includes(name))continue;const path=join(directory,name);const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await fd.close();const children=await readdir(path);if(children.some(file=>name==="inputs"?!/^(media-\d+|font-\d+-\d+)$/.test(file):file!=="profile"&&!/^audio-source\.wav(\.[a-f0-9-]{36}\.pending)?$/.test(file)))return false;groups.push({path,names:children});}
  for(const group of groups){for(const name of group.names){if(group.path.endsWith("/output")&&name==="profile")await inspectOrCleanComposerProfile(join(group.path,name),{maxBytes:image.composerReservedSpoolBytes,cleanup:true});else await unlink(join(group.path,name));}await rmdir(group.path);}if(names.includes("composition.json"))await unlink(join(directory,"composition.json"));await rmdir(directory);const parent=await open(dirname(directory),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await parent.sync();}finally{await parent.close();}return true;
 }
 return {
 async start(input){const path=key(input);if(live.has(path))throw new Error("Composer old claim already closed/started");const abort=new AbortController();const signalAbort=()=>abort.abort();input.signal.addEventListener("abort",signalAbort,{once:true});if(input.signal.aborted)abort.abort();
  const active=async()=>{composer.assertNativeLease();if(abort.signal.aborted||await exists(path+".compose.closed"))throw new Error("Composer claim closed");};
  const work=new Promise<{bytes:number;sha256:string}>((resolve,reject)=>{setTimeout(()=>{void(async()=>{
   await active();await populateOwnedComposerInputs(image,composer,input,abort.signal);await active();await composer.create(input.jobId,input.claimToken);await active();await composer.start(input.jobId,input.claimToken);await active();
   const result=await composer.readResult(input.jobId,input.claimToken,1024,abort.signal) as {bytes:number;sha256:string};
   if(!Number.isSafeInteger(result?.bytes)||result.bytes<44||result.bytes>64*1024*1024||!/^[a-f0-9]{64}$/.test(result.sha256))throw new Error("Composer output metadata invalid");
   await composer.stop(input.jobId,input.claimToken);if(!await composer.confirmStopped(input.jobId,input.claimToken))throw new Error("Composer process stop proof refused");await active();
   // Read measured output ONLY AFTER producer's irreversible stop proof. This
   // is a NEW no-clobber copy, never rename/reuse an ambiguous prior artifact.
   const output=await open(join(path,"output","audio-source.wav"),constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await output.stat();if(!stat.isFile()||stat.size!==result.bytes)throw new Error("Composer output actual size mismatch");const destination=asr.claimDirectory(input.jobId,input.claimToken);await mkdir(destination,{mode:0o700});async function* bytes(){let offset=0;while(offset<stat.size){await active();const buffer=Buffer.alloc(Math.min(64*1024,stat.size-offset));const read=await output.read(buffer,0,buffer.length,offset);if(!read.bytesRead)throw new Error("Composer output truncated");offset+=read.bytesRead;yield buffer.subarray(0,read.bytesRead);}}const copied=await spoolTranscriptionWav(bytes(),join(destination,"audio-source.wav"),{maxDurationSeconds:image.maxDurationSeconds,maxBytes:64*1024*1024,signal:abort.signal});const after=await output.stat();if(copied.bytes!==result.bytes||copied.sha256!==result.sha256||stat.size!==after.size||stat.mtimeMs!==after.mtimeMs||stat.ctimeMs!==after.ctimeMs)throw new Error("Composer output actual hash/identity mismatch");return {bytes:copied.bytes,sha256:copied.sha256};}finally{await output.close();}
  })().then(resolve,reject);},0);}).finally(()=>input.signal.removeEventListener("abort",signalAbort));void work.catch(()=>{});live.set(path,{abort,work});return {artifact:work};
 },
 async closeClaim(claim){await closeFence(claim);const state=live.get(key(claim));state?.abort.abort();if(state?.closing)return state.closing;const closing=(async()=>{await composer.stop(claim.jobId,claim.claimToken);await state?.work.catch(()=>{});if(!await composer.confirmStopped(claim.jobId,claim.claimToken))throw new Error("Composer stop proof refused");if(!await cleanup(claim))throw new Error("Composer cleanup proof refused");live.delete(key(claim));})();if(state)state.closing=closing;try{await closing;}catch(error){if(state)state.closing=undefined;throw error;}},
 async confirmStopped(claim){try{if(!await exists(key(claim)+".compose.closed")||live.has(key(claim))||!await composer.confirmStopped(claim.jobId,claim.claimToken))return false;try{const fd=await open(key(claim),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await fd.close();await readdir(key(claim));return false;}catch(error){return (error as NodeJS.ErrnoException).code==="ENOENT";}}catch{return false;}},
 };
}
