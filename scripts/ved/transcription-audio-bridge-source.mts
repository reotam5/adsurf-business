import assert from "node:assert/strict";
import {mkdtemp,readdir,rm} from "node:fs/promises";import {tmpdir} from "node:os";import {join} from "node:path";
import {createTranscriptionAudioBridge} from "../../apps/api/src/node-studio/ved-transcription-audio-bridge.js";
import {mono16kWavStream} from "../../packages/opencut-core/src/platform/transcription-pcm.js";
const root=await mkdtemp(join(tmpdir(),"ved-audio-bridge-source-"));
const runtime={qualificationId:"source-fixture",modelIdentity:"source-fixture-model",multilingual:true as const,sampleRate:16000 as const,maxDurationSeconds:1,maxRunSeconds:1};
const slot={jobId:"11111111-1111-1111-1111-111111111111",claimToken:"22222222-2222-2222-2222-222222222222",qualificationId:runtime.qualificationId,modelIdentity:runtime.modelIdentity,destination:join(root,"audio.wav"),maxDurationSeconds:1,maxBytes:1000,expiresAt:Date.now()+60_000};
const valid=new Uint8Array(await new Response(mono16kWavStream(null,{durationSeconds:0.01,maxBytes:1000}).stream).arrayBuffer());
function req(token:string,bytes=valid,headers:Record<string,string>={}){return new Request("http://127.0.0.1/transcription-audio",{method:"POST",headers:{"x-ved-token":token,"content-type":"audio/wav",...headers},body:bytes});}
try{
 const exact={sampleRate:16000,length:160,numberOfChannels:1,getChannelData:()=>new Float32Array(160)};
 assert.equal(mono16kWavStream(exact,{durationSeconds:0.01,maxBytes:364}).byteLength,364);
 assert.throws(()=>mono16kWavStream({...exact,length:161,getChannelData:()=>new Float32Array(161)},{durationSeconds:0.01,maxBytes:1000}),/mixer/);
 const disabled=createTranscriptionAudioBridge(slot,()=>undefined);const untouched=req(disabled.token);assert.equal((await disabled.handle(untouched)).status,503);assert.equal(untouched.bodyUsed,false);
 let enabled=true;const bridge=createTranscriptionAudioBridge(slot,()=>enabled?runtime:undefined);
 const bad=req("bad");assert.equal((await bridge.handle(bad)).status,403);assert.equal(bad.bodyUsed,false);
 const mismatch=createTranscriptionAudioBridge(slot,()=>({...runtime,modelIdentity:"different"}));assert.equal((await mismatch.handle(req(mismatch.token))).status,503);
 const response=await bridge.handle(req(bridge.token,valid,{"x-ved-output-bytes":"1"}));assert.equal(response.status,201);assert.equal((await response.json()).bytes,valid.length);
 const replay=req(bridge.token);assert.equal((await bridge.handle(replay)).status,409);assert.equal(replay.bodyUsed,false);
 enabled=false;assert.equal((await bridge.handle(req(bridge.token))).status,503);
 const revoked=createTranscriptionAudioBridge({...slot,destination:join(root,"revoked.wav")},()=>runtime);revoked.revoke();const denied=req(revoked.token);assert.equal((await revoked.handle(denied)).status,409);assert.equal(denied.bodyUsed,false);
 const expired=createTranscriptionAudioBridge({...slot,destination:join(root,"expired.wav"),expiresAt:Date.now()+100},()=>runtime);const now=Date.now;Date.now=()=>now()+101;try{const expiredRequest=req(expired.token);assert.equal((await expired.handle(expiredRequest)).status,409);assert.equal(expiredRequest.bodyUsed,false);}finally{Date.now=now;}
 const concurrent=createTranscriptionAudioBridge({...slot,destination:join(root,"concurrent.wav")},()=>runtime);const first=concurrent.handle(req(concurrent.token));const second=req(concurrent.token);assert.equal((await concurrent.handle(second)).status,409);assert.equal(second.bodyUsed,false);assert.equal((await first).status,201);
 const upload=createTranscriptionAudioBridge({...slot,destination:join(root,"aborted.wav")},()=>runtime);const abort=new AbortController();let canceled=false;const hanging=new ReadableStream<Uint8Array>({cancel(){canceled=true;}});const pendingRequest=new Request("http://127.0.0.1/transcription-audio",{method:"POST",headers:{"x-ved-token":upload.token,"content-type":"audio/wav"},body:hanging,signal:abort.signal,duplex:"half"} as RequestInit&{duplex:"half"});const pending=upload.handle(pendingRequest);abort.abort();assert.equal((await pending).status,409);assert.equal(canceled,true);
 assert.deepEqual((await readdir(root)).sort(),["audio.wav","concurrent.wav"]);
 console.log("TRANSCRIPTION_AUDIO_BRIDGE_SOURCE_PASS: unqualified503, modelmismatch503, unauth403, no rejected body consumed, actualbytes not header, oneuse/replay, revocation; no listener/HTTP/browser/model/DB");
}finally{await rm(root,{recursive:true,force:true});}
