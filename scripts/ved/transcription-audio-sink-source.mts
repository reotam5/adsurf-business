import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {join} from "node:path";import {tmpdir} from "node:os";
import {spoolTranscriptionWav} from "../../apps/api/src/node-studio/ved-transcription-audio-sink.js";
import {mono16kWavStream} from "../../packages/opencut-core/src/platform/transcription-pcm.js";
const root=await mkdtemp(join(tmpdir(),"ved-audio-sink-source-"));
const valid=new Uint8Array(await new Response(mono16kWavStream(null,{durationSeconds:0.01,maxBytes:1000}).stream).arrayBuffer());
async function* body(bytes:Uint8Array){for(let offset=0;offset<bytes.length;offset+=7)yield bytes.subarray(offset,offset+7);}
try{
 const result=await spoolTranscriptionWav(body(valid),join(root,"audio.wav"),{maxDurationSeconds:1,maxBytes:1000});assert.equal(result.sha256,createHash("sha256").update(valid).digest("hex"));assert.equal(result.bytes,valid.length);assert.equal(result.durationSeconds,0.01);assert.equal((await readFile(join(root,"audio.wav"))).length,valid.length);
 await assert.rejects(()=>spoolTranscriptionWav(body(valid),join(root,"audio.wav"),{maxDurationSeconds:1,maxBytes:1000}),/EEXIST/);
 await assert.rejects(()=>spoolTranscriptionWav(body(valid.subarray(0,valid.length-1)),join(root,"short.wav"),{maxDurationSeconds:1,maxBytes:1000}),/incomplete/);
 const extra=new Uint8Array(valid.length+1);extra.set(valid);await assert.rejects(()=>spoolTranscriptionWav(body(extra),join(root,"long.wav"),{maxDurationSeconds:1,maxBytes:1000}),/exceeds/);
 await assert.rejects(()=>spoolTranscriptionWav(body(valid),join(root,"bound.wav"),{maxDurationSeconds:1,maxBytes:100}),/bound|canonical/);
 const bad=valid.slice();bad[22]=2;await assert.rejects(()=>spoolTranscriptionWav(body(bad),join(root,"bad.wav"),{maxDurationSeconds:1,maxBytes:1000}),/canonical/);
 const controller=new AbortController();controller.abort();await assert.rejects(()=>spoolTranscriptionWav(body(valid),join(root,"cancel.wav"),{maxDurationSeconds:1,maxBytes:1000,signal:controller.signal}),/canceled/);
 const mid=new AbortController();async function* midBody(){yield valid.subarray(0,7);mid.abort();yield valid.subarray(7);}
 await assert.rejects(()=>spoolTranscriptionWav(midBody(),join(root,"midcancel.wav"),{maxDurationSeconds:1,maxBytes:1000,signal:mid.signal}),/canceled/);
 assert.deepEqual(await readdir(root),["audio.wav"]);
 console.log("TRANSCRIPTION_AUDIO_SINK_ACTUAL_SOURCE_PASS: actual7bytechunks/header/size/hash path, undersize/oversize/ratechannel/cap/cancel/no-clobber/pendingcleanup; real scratch files only, no HTTP/browser/model/DB runtime");
}finally{await rm(root,{recursive:true,force:true});}
