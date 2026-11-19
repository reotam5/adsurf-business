// One-shot contained image entry source. No downloads and no API service.
// NOT enabled/packaged/qualified by this file. Audio composition is a prior
// separately contained stage; /job contains only server-prepared fixed files.
import {constants} from "node:fs";
import {open,type FileHandle} from "node:fs/promises";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {pathToFileURL} from "node:url";
import {parseVedTranscriptionLanguage} from "opencut-core/platform/transcription-jobs.js";
import {VED_WHISPER_SOURCE_COMMIT,VED_WHISPER_CLI_SOURCE_SHA256} from "./node-studio/ved-transcription-image-qualification.js";
import {parseWhisperCliResult} from "opencut-core/platform/whisper-result.js";
async function boundedRead(path:string,maxBytes:number):Promise<Buffer>{const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const before=await file.stat();if(!before.isFile()||before.size>maxBytes)throw new Error("ASR input file exceeds bound");const buffer=Buffer.alloc(maxBytes+1);let bytes=0;while(bytes<buffer.length){const read=await file.read(buffer,bytes,buffer.length-bytes,bytes);if(read.bytesRead===0)break;bytes+=read.bytesRead;}const after=await file.stat();if(bytes>maxBytes||bytes!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error("ASR file changed or exceeded bound");return buffer.subarray(0,bytes);}finally{await file.close();}}
async function digest(file:FileHandle):Promise<string>{const before=await file.stat();if(!before.isFile())throw new Error("ASR immutable input is not regular");const hash=createHash("sha256");for await(const bytes of file.createReadStream({autoClose:false,start:0}))hash.update(bytes);const after=await file.stat();if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error("ASR immutable input changed");return hash.digest("hex");}
export async function containedWhisperMain():Promise<void>{
 const request=JSON.parse((await boundedRead("/job/request.json",16*1024)).toString("utf8"));
 const manifestBytes=await boundedRead("/model/manifest.json",16*1024);
 if(typeof request.expectedManifestSha256!=="string"||!/^[a-f0-9]{64}$/.test(request.expectedManifestSha256)||createHash("sha256").update(manifestBytes).digest("hex")!==request.expectedManifestSha256)throw new Error("ASR manifest lacks external release pin");
 const manifest=JSON.parse(manifestBytes.toString("utf8"));
 if(manifest.schemaVersion!==1||manifest.cliCommit!==VED_WHISPER_SOURCE_COMMIT||manifest.cliSourceSha256!==VED_WHISPER_CLI_SOURCE_SHA256)throw new Error("ASR CLI source schema is not pinned");
 const notices=[["/opt/whisper/licenses/whisper.txt",manifest.whisperLicenseSha256],["/opt/whisper/licenses/whisper-cpp.txt",manifest.whisperCppLicenseSha256]];
 for(const [path,expected] of notices){if(typeof expected!=="string"||!/^[a-f0-9]{64}$/.test(expected)||createHash("sha256").update(await boundedRead(path,16*1024)).digest("hex")!==expected)throw new Error("ASR license notice bytes mismatch");}
 const language=parseVedTranscriptionLanguage(request.language);
 if(request.task!=="transcribe"||!Number.isFinite(request.maxDurationSeconds)||request.maxDurationSeconds<=0||request.maxDurationSeconds>1800||request.qualificationId!==manifest.qualificationId||request.modelIdentity!==manifest.modelIdentity||manifest.multilingual!==true||manifest.sampleRate!==16000||!Array.isArray(manifest.licenseIds)||!manifest.licenseIds.includes("whisper-mit")||!manifest.licenseIds.includes("whisper-cpp-mit")||!Number.isSafeInteger(manifest.maxResultBytes)||manifest.maxResultBytes<1024||manifest.maxResultBytes>2_000_000)throw new Error("ASR image/model qualification mismatch");
 const handles:FileHandle[]=[];
 try{
 const binary=await open("/opt/whisper/bin/whisper-cli",constants.O_RDONLY|constants.O_NOFOLLOW);handles.push(binary);
 const model=await open("/model/model.bin",constants.O_RDONLY|constants.O_NOFOLLOW);handles.push(model);
 if(!Number.isSafeInteger(manifest.modelBytes)||(await model.stat()).size!==manifest.modelBytes||!/^[a-f0-9]{64}$/.test(manifest.binarySha256)||!/^[a-f0-9]{64}$/.test(manifest.modelSha256)||await digest(binary)!==manifest.binarySha256||await digest(model)!==manifest.modelSha256)throw new Error("ASR immutable bytes mismatch");
 const wav=await open("/job/audio.wav",constants.O_RDONLY|constants.O_NOFOLLOW);handles.push(wav);
 try{const stat=await wav.stat();const header=Buffer.alloc(44);const {bytesRead}=await wav.read(header,0,44,0);const bound=44+Math.ceil(request.maxDurationSeconds*16000)*2;
  if(!stat.isFile()||stat.size<44||stat.size>bound||bytesRead!==44||header.toString("ascii",0,4)!=="RIFF"||header.toString("ascii",8,12)!=="WAVE"||header.toString("ascii",12,16)!=="fmt "||header.readUInt32LE(16)!==16||header.readUInt16LE(20)!==1||header.readUInt16LE(22)!==1||header.readUInt32LE(24)!==16000||header.readUInt16LE(34)!==16||header.toString("ascii",36,40)!=="data"||header.readUInt32LE(40)!==stat.size-44)throw new Error("ASR requires bounded mono16kPCM16WAV");
 }finally{/* keep the validated inode open until the contained child exits */}
 // Exact fixed paths, argument array, original-language task (no -tr),
 // CPU-only baseline pending resource qualification, no job command/URL.
 await new Promise<void>((resolve,reject)=>{
  const child=spawn("/proc/self/fd/3",["--model","/proc/self/fd/4","--file","/proc/self/fd/5","--language",language,"--output-json","--output-file","/tmp/asr-result","--no-gpu","--no-prints"],{stdio:["ignore","ignore","pipe",binary.fd,model.fd,wav.fd],env:{PATH:"/usr/bin:/bin",HOME:"/tmp"}});
  let stderrBytes=0;if(!child.stderr){child.kill("SIGKILL");reject(new Error("ASR stderr capture unavailable"));return;}child.stderr.on("data",(chunk:Buffer)=>{stderrBytes+=chunk.length;if(stderrBytes>64*1024)child.kill("SIGKILL");});
  child.once("error",reject);child.once("close",(code,signal)=>{if(code===0&&!signal&&stderrBytes<=64*1024)resolve();else reject(new Error("Contained ASR process failed"));});
 });
 const raw=JSON.parse((await boundedRead("/tmp/asr-result.json",manifest.maxResultBytes)).toString("utf8"));
 const result=parseWhisperCliResult(raw,language,request.maxDurationSeconds);
 const output=JSON.stringify(result);if(Buffer.byteLength(output)>manifest.maxResultBytes)throw new Error("ASR output exceeds result cap");
 process.stdout.write(output);
 }finally{await Promise.all(handles.map(file=>file.close()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void containedWhisperMain().catch(()=>{process.stderr.write("Contained transcription failed\n");process.exitCode=1;});
