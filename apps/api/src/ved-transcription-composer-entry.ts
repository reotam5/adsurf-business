// One-shot contained composer entry SOURCE. Not built, installed or qualified.
// Fixed read-only /job inputs, /opt/composer bundle/browser, writable /output.
// This module never starts on import. Container supervisor owns actual stop
// proof; browser.close/server.close are cleanup, NOT irreversible process proof.
import {transcriptionDiskBudget} from "opencut-core/platform/transcription-disk-budget.js";
import {inspectOrCleanComposerProfile} from "./node-studio/ved-transcription-profile.js";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import {pathToFileURL} from "node:url";
import type {Socket} from "node:net";
import {chromium,type BrowserContext} from "playwright-core";
import {createImmutableComposerStaticHandler,type ImmutableComposerFile} from "./node-studio/ved-transcription-composer-static.js";
import {composePinnedTranscriptionAudio,type PinnedCompositionInput} from "./node-studio/ved-transcription-composer-page.js";
import {createTranscriptionAudioBridge} from "./node-studio/ved-transcription-audio-bridge.js";
async function boundedFile(path:string,cap:number):Promise<Buffer>{const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const before=await fd.stat();if(!before.isFile()||before.size>cap)throw new Error("Composer input exceeds bound");const buffer=Buffer.alloc(cap+1);let length=0;while(length<buffer.length){const read=await fd.read(buffer,length,buffer.length-length,length);if(!read.bytesRead)break;length+=read.bytesRead;}const after=await fd.stat();if(length>cap||length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error("Composer input changed");return buffer.subarray(0,length);}finally{await fd.close();}}
function digest(bytes:Uint8Array){return createHash("sha256").update(bytes).digest("hex");}
function inventory(raw:unknown,prefix:string):Map<string,ImmutableComposerFile>{if(!Array.isArray(raw)||raw.length>2048)throw new Error("Composer inventory bound exceeded");const result=new Map<string,ImmutableComposerFile>();let total=0;for(const file of raw){if(!file||typeof file.key!=="string"||typeof file.name!=="string"||!/^[a-zA-Z0-9_.-]+$/.test(file.name)||file.name==="."||file.name===".."||result.has(file.key)||!Number.isSafeInteger(file.bytes)||file.bytes<=0||file.bytes>2*1024*1024*1024)throw new Error("Composer inventory identity invalid");total+=file.bytes;if(total>8*1024*1024*1024)throw new Error("Composer inventory aggregate exceeds qualification ceiling");result.set(file.key,{path:prefix+file.name,bytes:file.bytes,sha256:file.sha256,contentType:file.contentType});}return result;}
export async function containedComposerMain():Promise<void>{
 const request=JSON.parse((await boundedFile("/job/composition.json",2*1024*1024)).toString("utf8"));
 const manifestBytes=await boundedFile("/opt/composer/manifest.json",16*1024);
 if(typeof request.expectedComposerManifestSha256!=="string"||!/^[a-f0-9]{64}$/.test(request.expectedComposerManifestSha256)||digest(manifestBytes)!==request.expectedComposerManifestSha256)throw new Error("Composer external manifest pin missing");
 const manifest=JSON.parse(manifestBytes.toString("utf8"));
 if(manifest.schemaVersion!==1||manifest.qualificationId!==request.qualificationId||manifest.network!=="none"||manifest.localMediaOnly!==true||!Number.isFinite(manifest.maxRunSeconds)||manifest.maxRunSeconds<=0||manifest.maxRunSeconds>1800||!Number.isFinite(manifest.maxDurationSeconds)||manifest.maxDurationSeconds<=0||manifest.maxDurationSeconds>1800||!Number.isSafeInteger(manifest.maxBytes)||manifest.maxBytes<44||manifest.maxBytes>64*1024*1024)throw new Error("Composer qualification mismatch");
 // Browser image contains the executable at this exact path. Its whole image,
 // runtime dependencies and bundle inventory are independently reviewed pins.
 const browserFd=await open("/opt/composer/chromium",constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await browserFd.stat();if(!stat.isFile())throw new Error("Composer browser not regular");const hash=createHash("sha256");for await(const bytes of browserFd.createReadStream({autoClose:false,start:0}))hash.update(bytes);const after=await browserFd.stat();if(hash.digest("hex")!==manifest.browserSha256||stat.size!==after.size||stat.mtimeMs!==after.mtimeMs||stat.ctimeMs!==after.ctimeMs)throw new Error("Composer browser bytes mismatch");}finally{await browserFd.close();}
 const bundle=inventory(manifest.bundle,"/opt/composer/bundle/");const media=inventory(request.media,"/job/inputs/");const fonts=inventory(request.fonts,"/job/inputs/");
 if(digest(Buffer.from(JSON.stringify(manifest.bundle)))!==manifest.bundleSha256)throw new Error("Composer bundle inventory mismatch");
 const budget=transcriptionDiskBudget({mediaBytes:[...media.values()].map(file=>file.bytes),fontBytes:[...fonts.values()].map(file=>file.bytes),durationSeconds:manifest.maxDurationSeconds,profileScratchBytes:manifest.profileScratchBytes});
 if(JSON.stringify(budget)!==JSON.stringify(request.diskBudget))throw new Error("Composer immutable disk peak mismatch");
 const pinned=request.input as PinnedCompositionInput;
 if(!pinned||pinned.maxDurationSeconds!==manifest.maxDurationSeconds||pinned.maxBytes!==manifest.maxBytes||!Array.isArray(pinned.assets)||pinned.assets.length!==media.size||pinned.assets.some(asset=>!media.has(asset.assetId)))throw new Error("Composer pinned asset inventory mismatch");
 const abort=new AbortController();const deadline=setTimeout(()=>abort.abort(),manifest.maxRunSeconds*1000);
 const audio=createTranscriptionAudioBridge({jobId:request.jobId,claimToken:request.claimToken,qualificationId:manifest.qualificationId,modelIdentity:request.modelIdentity,destination:"/output/audio-source.wav",maxDurationSeconds:manifest.maxDurationSeconds,maxBytes:manifest.maxBytes,expiresAt:Date.now()+manifest.maxRunSeconds*1000},()=>abort.signal.aborted?undefined:{qualificationId:manifest.qualificationId,modelIdentity:request.modelIdentity,multilingual:true,sampleRate:16000,maxDurationSeconds:manifest.maxDurationSeconds,maxRunSeconds:manifest.maxRunSeconds});
 const staticFiles=createImmutableComposerStaticHandler({bundle,media,fonts},audio.token);let artifact:unknown;let context:BrowserContext|undefined;const sockets=new Set<Socket>();
 const server=createServer((incoming,outgoing)=>{void(async()=>{const controller=new AbortController();incoming.once("aborted",()=>controller.abort());const headers=new Headers();for(const [key,value]of Object.entries(incoming.headers)){if(typeof value==="string")headers.set(key,value);}const method=incoming.method??"GET";const url=new URL(incoming.url??"/","http://127.0.0.1:8123");const request=new Request(url,{method,headers,signal:controller.signal,...(method!=="GET"&&method!=="HEAD"?{body:Readable.toWeb(incoming),duplex:"half"}:{})} as RequestInit&{duplex?:"half"});const response=url.pathname==="/transcription-audio"?await audio.handle(request):await staticFiles.handle(request);if(response.status===201)artifact=await response.clone().json();outgoing.writeHead(response.status,Object.fromEntries(response.headers));if(response.body)await pipeline(Readable.fromWeb(response.body as import("stream/web").ReadableStream),outgoing);else outgoing.end();})().catch(()=>{outgoing.destroy();});});
 server.on("connection",socket=>{sockets.add(socket);socket.on("close",()=>sockets.delete(socket));});
 const closeIo=()=>{audio.revoke();void staticFiles.close();for(const socket of sockets)socket.destroy();void context?.close().catch(()=>{});};abort.signal.addEventListener("abort",closeIo,{once:true});
 let profileCheckWork:Promise<void>|undefined;let profileFailure=false;
 const profileCheck=()=>profileCheckWork??=(async()=>{try{await inspectOrCleanComposerProfile("/output/profile",{maxBytes:budget.profileBytes});}catch{profileFailure=true;abort.abort();}})().finally(()=>{profileCheckWork=undefined;});
 const profileTimer=setInterval(()=>void profileCheck(),100);
 try{
  await profileCheck();
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(8123,"127.0.0.1",resolve);});if(abort.signal.aborted)throw new Error("Composer canceled");
  context=await chromium.launchPersistentContext("/output/profile",{executablePath:"/opt/composer/chromium",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--disable-crash-reporter"],viewport:{width:1920,height:1080},deviceScaleFactor:1});
  await context.route("**/*",route=>{const url=new URL(route.request().url());return url.origin==="http://127.0.0.1:8123"?route.continue():route.abort("blockedbyclient");});
  const page=await context.newPage();page.setDefaultTimeout(manifest.maxRunSeconds*1000);await composePinnedTranscriptionAudio(page,pinned,audio.token,abort.signal);await profileCheck();if(!artifact||abort.signal.aborted||profileFailure)throw new Error("Composer produced no acknowledged artifact");
 }finally{clearInterval(profileTimer);clearTimeout(deadline);closeIo();await profileCheckWork;await context?.close();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
 process.stdout.write(JSON.stringify(artifact));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void containedComposerMain().catch(()=>{process.stderr.write("Contained composition failed\n");process.exitCode=1;});
