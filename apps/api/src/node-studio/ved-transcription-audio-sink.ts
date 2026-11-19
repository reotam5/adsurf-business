// Filesystem sink for the future authenticated loopback bridge. Actual bytes
// are counted and the canonical WAV header is checked, never trusted from an
// HTTP header. No route/server is installed by this module.
import {constants} from "node:fs";
import {open,link,unlink} from "node:fs/promises";
import {dirname} from "node:path";
import {randomUUID,createHash} from "node:crypto";
export async function spoolTranscriptionWav(source:AsyncIterable<Uint8Array>,destination:string,bounds:{maxDurationSeconds:number;maxBytes:number;signal?:AbortSignal}):Promise<{bytes:number;sha256:string;durationSeconds:number}>{
 if(!Number.isFinite(bounds.maxDurationSeconds)||bounds.maxDurationSeconds<=0||bounds.maxDurationSeconds>1800||!Number.isSafeInteger(bounds.maxBytes)||bounds.maxBytes<44||bounds.maxBytes>64*1024*1024)throw new Error("Unqualified transcription sink bound");
 const limit=Math.min(bounds.maxBytes,44+Math.ceil(bounds.maxDurationSeconds*16000)*2);
 const temporary=destination+"."+randomUUID()+".pending";
 const file=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 const hash=createHash("sha256");const header=Buffer.alloc(44);let headerBytes=0;let bytes=0;let expected:number|null=null;
 try{
  for await(const chunk of source){
   if(bounds.signal?.aborted)throw new DOMException("Transcription audio canceled","AbortError");
   if(!(chunk instanceof Uint8Array)||bytes+chunk.byteLength>limit)throw new Error("Transcription audio exceeds actual byte bound");
   if(headerBytes<44){const take=Math.min(44-headerBytes,chunk.length);header.set(chunk.subarray(0,take),headerBytes);headerBytes+=take;
    if(headerBytes===44){
     const data=header.readUInt32LE(40);expected=44+data;
     if(header.toString("ascii",0,4)!=="RIFF"||header.readUInt32LE(4)!==expected-8||header.toString("ascii",8,12)!=="WAVE"||header.toString("ascii",12,16)!=="fmt "||header.readUInt32LE(16)!==16||header.readUInt16LE(20)!==1||header.readUInt16LE(22)!==1||header.readUInt32LE(24)!==16000||header.readUInt32LE(28)!==32000||header.readUInt16LE(32)!==2||header.readUInt16LE(34)!==16||header.toString("ascii",36,40)!=="data"||data===0||data%2!==0||expected>limit)throw new Error("Transcription sink requires bounded canonical mono16kPCM16WAV");
    }
   }
   if(expected!==null&&bytes+chunk.length>expected)throw new Error("Audio body exceeds its measured WAV length");
   let written=0;while(written<chunk.byteLength){const result=await file.write(chunk,written,chunk.byteLength-written);if(result.bytesWritten<=0)throw new Error("Audio spool write stalled");written+=result.bytesWritten;}
   hash.update(chunk);bytes+=chunk.byteLength;
  }
  if(bounds.signal?.aborted)throw new DOMException("Transcription audio canceled","AbortError");
  if(expected===null||bytes!==expected)throw new Error("Audio body is incomplete");
  await file.sync();await file.close();
  // Atomic no-clobber publication: never overwrite a prior claim's audio.
  if(bounds.signal?.aborted)throw new DOMException("Transcription audio canceled","AbortError");
  await link(temporary,destination);await unlink(temporary);
  const directory=await open(dirname(destination),constants.O_RDONLY);try{await directory.sync();}finally{await directory.close();}
  return {bytes,sha256:hash.digest("hex"),durationSeconds:(bytes-44)/32000};
 }finally{
  await file.close().catch(()=>{});
  await unlink(temporary).catch(()=>{});
 }
}
