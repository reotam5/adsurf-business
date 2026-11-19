// Request handler source only. Nothing installs a listener or enables jobs.
// The future qualified adapter owns this claim-specific closure and artifact.
import {randomBytes,timingSafeEqual} from "node:crypto";
import {spoolTranscriptionWav} from "./ved-transcription-audio-sink.js";
type Qualification={qualificationId:string;modelIdentity:string;multilingual:true;sampleRate:16000;maxDurationSeconds:number;maxRunSeconds:number};
type Slot={jobId:string;claimToken:string;qualificationId:string;modelIdentity:string;destination:string;maxDurationSeconds:number;maxBytes:number;expiresAt:number};
export function createTranscriptionAudioBridge(input:Slot,currentRuntime:()=>Qualification|undefined){
 const slot=Object.freeze({...input});
 if(![slot.jobId,slot.claimToken].every(value=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))||!slot.qualificationId||!slot.modelIdentity||!slot.destination.startsWith("/")||!Number.isFinite(slot.expiresAt)||slot.expiresAt<=Date.now()||slot.expiresAt-Date.now()>1800_000||!Number.isFinite(slot.maxDurationSeconds)||slot.maxDurationSeconds<=0||slot.maxDurationSeconds>1800||!Number.isSafeInteger(slot.maxBytes)||slot.maxBytes<44||slot.maxBytes>64*1024*1024)throw new Error("Unqualified audio bridge slot");
 const token=randomBytes(32).toString("hex");const secret=Buffer.from(token,"ascii");let consumed=false;const revoked=new AbortController();
 const qualified=()=>{const runtime=currentRuntime();return !!runtime&&runtime.qualificationId===slot.qualificationId&&runtime.modelIdentity===slot.modelIdentity&&runtime.multilingual===true&&runtime.sampleRate===16000&&Number.isFinite(runtime.maxRunSeconds)&&runtime.maxRunSeconds>0&&runtime.maxRunSeconds<=1800&&Number.isFinite(runtime.maxDurationSeconds)&&runtime.maxDurationSeconds>=slot.maxDurationSeconds&&runtime.maxDurationSeconds<=1800;};
 return {token,revoke:()=>revoked.abort(),async handle(request:Request):Promise<Response>{
  // Check qualification before token/body access, exactly as start admission.
  if(!qualified())return new Response(null,{status:503});
  const supplied=request.headers.get("x-ved-token")??"";
  if(!/^[a-f0-9]{64}$/.test(supplied)||!timingSafeEqual(Buffer.from(supplied,"ascii"),secret))return new Response(null,{status:403});
  const url=new URL(request.url);
  if(url.pathname!=="/transcription-audio"||url.search)return new Response(null,{status:404});
  if(request.method!=="POST")return new Response(null,{status:405});
  if(request.headers.get("content-type")!=="audio/wav")return new Response(null,{status:415});
  if(consumed||revoked.signal.aborted||slot.expiresAt<=Date.now())return new Response(null,{status:409});
  if(!request.body)return new Response(null,{status:400});
  consumed=true; // Reserve before the first await. No retry, including errors.
  const controller=new AbortController();
  const abort=()=>controller.abort();request.signal.addEventListener("abort",abort,{once:true});revoked.signal.addEventListener("abort",abort,{once:true});
  if(request.signal.aborted||revoked.signal.aborted)abort();
  const deadline=setTimeout(abort,Math.max(0,slot.expiresAt-Date.now()));
  const reader=request.body.getReader();
  const cancel=()=>{void reader.cancel().catch(()=>{});};controller.signal.addEventListener("abort",cancel,{once:true});
  async function* body(){try{while(!controller.signal.aborted){const next=await reader.read();if(next.done)return;yield next.value;}}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}}
  try{
   const result=await spoolTranscriptionWav(body(),slot.destination,{maxDurationSeconds:slot.maxDurationSeconds,maxBytes:slot.maxBytes,signal:controller.signal});
   if(!qualified()||controller.signal.aborted||slot.expiresAt<=Date.now())return new Response(null,{status:409});
   return Response.json(result,{status:201});
  }catch{return new Response(null,{status:controller.signal.aborted?409:400});}
  finally{clearTimeout(deadline);request.signal.removeEventListener("abort",abort);revoked.signal.removeEventListener("abort",abort);controller.signal.removeEventListener("abort",cancel);}
 }};
}
