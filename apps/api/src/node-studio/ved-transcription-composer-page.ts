// Side-effect-free page driver. Uses the SAME __vedRender.load and shared
// mixer-backed renderTranscriptionAudio implementation as the existing bundle.
// No browser launch, DB import, listener, timer, worker startup or model.
import type {Page} from "playwright-core";
export type PinnedCompositionInput={document:unknown;sceneId:string;assets:Array<{assetId:string;fileName:string;contentType:string;mediaMetadata:unknown}>;maxDurationSeconds:number;maxBytes:number};
export async function composePinnedTranscriptionAudio(page:Page,input:PinnedCompositionInput,token:string,signal:AbortSignal):Promise<void>{
 if(!/^[a-f0-9]{64}$/.test(token)||!input.sceneId||!Number.isFinite(input.maxDurationSeconds)||input.maxDurationSeconds<=0||input.maxDurationSeconds>1800||!Number.isSafeInteger(input.maxBytes)||input.maxBytes<44||input.maxBytes>64*1024*1024)throw new Error("Unqualified composition page input");
 // Fixed loopback INSIDE the network=none composer container. The contained
 // entrypoint owns port8123 and serves only measured staged inputs. Never use
 // host networking or host loopback as a route around container isolation.
 const base="http://127.0.0.1:8123";
 const active=()=>{if(signal.aborted)throw new Error("Composition claim closed");};
 await page.addInitScript(value=>{(window as unknown as {__VED_TOKEN__:string}).__VED_TOKEN__=value;},token);active();
 // Abort asks the same shared renderer to cancel. It is best-effort only;
 // process/bridge death is proven by the durable containment supervisor.
 const cancel=()=>{void page.evaluate(()=>{(window as unknown as {__vedRender?:{cancel:()=>void}}).__vedRender?.cancel();}).catch(()=>{});};
 signal.addEventListener("abort",cancel,{once:true});
 try{
  active();await page.goto(base+"/render.html",{waitUntil:"load"});active();
  await page.waitForFunction(()=>(window as unknown as {__vedRender?:{ready?:boolean}}).__vedRender?.ready===true,null,{timeout:60_000});active();
  const payload={document:input.document,assets:input.assets.map(asset=>({assetId:asset.assetId,url:base+"/media/"+encodeURIComponent(asset.assetId),name:asset.fileName,mimeType:asset.contentType,metadata:asset.mediaMetadata})),outputUrl:base+"/transcription-audio"};
  await page.evaluate(payload=>(window as unknown as {__vedRender:{load:(payload:unknown)=>Promise<void>}}).__vedRender.load(payload),payload);active();
  const result=await page.evaluate(bounds=>(window as unknown as {__vedRender:{renderTranscriptionAudio:(bounds:{sceneId:string;maxDurationSeconds:number;maxBytes:number})=>Promise<{success:boolean;error?:string}>}}).__vedRender.renderTranscriptionAudio(bounds),{sceneId:input.sceneId,maxDurationSeconds:input.maxDurationSeconds,maxBytes:input.maxBytes});active();
  if(!result.success)throw new Error("Pinned audio composition failed");
 }finally{signal.removeEventListener("abort",cancel);}
}
