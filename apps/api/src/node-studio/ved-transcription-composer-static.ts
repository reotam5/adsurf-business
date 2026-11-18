// Contained static input handler. No listener installed. Paths come ONLY from
// a measured server-prepared inventory in a read-only mount, never request URL.
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {createHash,timingSafeEqual} from "node:crypto";
import {Readable} from "node:stream";
export type ImmutableComposerFile={path:string;bytes:number;sha256:string;contentType:string};
export type ImmutableComposerInventory={bundle:ReadonlyMap<string,ImmutableComposerFile>;media:ReadonlyMap<string,ImmutableComposerFile>;fonts:ReadonlyMap<string,ImmutableComposerFile>};
export function createImmutableComposerStaticHandler(inventory:ImmutableComposerInventory,token:string){
 if(!/^[a-f0-9]{64}$/.test(token))throw new Error("Invalid composer token");
 const files={bundle:new Map(inventory.bundle),media:new Map(inventory.media),fonts:new Map(inventory.fonts)};
 for(const group of Object.values(files))for(const [key,value] of group){if(!key||!value.path.startsWith("/")||!Number.isSafeInteger(value.bytes)||value.bytes<=0||value.bytes>2*1024*1024*1024||!/^[a-f0-9]{64}$/.test(value.sha256)||!value.contentType||/[\r\n]/.test(value.contentType))throw new Error("Unmeasured composition input");group.set(key,Object.freeze({...value}));}
 const secret=Buffer.from(token,"ascii");const active=new Set<AbortController>();let closed=false;
 return {async close():Promise<void>{closed=true;for(const controller of active)controller.abort();},async handle(request:Request):Promise<Response>{
  if(closed)return new Response(null,{status:409});
  const url=new URL(request.url);if(url.search||request.method!=="GET")return new Response(null,{status:404});
  let file:ImmutableComposerFile|undefined;
  if(url.pathname.startsWith("/media/")||url.pathname.startsWith("/fonts/declared/")){
   const supplied=request.headers.get("x-ved-token")??"";if(!/^[a-f0-9]{64}$/.test(supplied)||!timingSafeEqual(Buffer.from(supplied,"ascii"),secret))return new Response(null,{status:403});
   if(url.pathname.startsWith("/media/")){let id:string;try{id=decodeURIComponent(url.pathname.slice(7));}catch{return new Response(null,{status:404});}file=files.media.get(id);}
   else file=files.fonts.get(url.pathname.slice("/fonts/declared/".length));
  }else file=files.bundle.get(url.pathname==="/"?"/render.html":url.pathname);
  if(!file)return new Response(null,{status:404});
  const controller=new AbortController();active.add(controller);const abort=()=>controller.abort();request.signal.addEventListener("abort",abort,{once:true});if(request.signal.aborted)abort();
  const pinned=file;let fd:Awaited<ReturnType<typeof open>>|undefined;
  try{
   fd=await open(pinned.path,constants.O_RDONLY|constants.O_NOFOLLOW);const before=await fd.stat();if(!before.isFile()||before.size!==pinned.bytes)throw new Error("Composer file identity mismatch");
   // Verify same open inode before serving even the first byte. Mount must be
   // genuinely immutable at runtime; stat checks are not a writable-file lock.
   const hash=createHash("sha256");for await(const bytes of fd.createReadStream({autoClose:false,start:0})){if(controller.signal.aborted)throw new Error("Composer input closed");hash.update(bytes);}const after=await fd.stat();
   if(hash.digest("hex")!==pinned.sha256||before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||controller.signal.aborted||closed)throw new Error("Composer input changed");
   const source=fd.createReadStream({autoClose:true,start:0,end:pinned.bytes-1});fd=undefined;
   const finish=()=>{active.delete(controller);request.signal.removeEventListener("abort",abort);};source.once("close",finish);source.once("error",finish);controller.signal.addEventListener("abort",()=>source.destroy(new Error("Composer input closed")),{once:true});
   return new Response(Readable.toWeb(source) as ReadableStream<Uint8Array>,{status:200,headers:{"content-type":pinned.contentType,"content-length":String(pinned.bytes),"cache-control":"no-store"}});
  }catch{active.delete(controller);request.signal.removeEventListener("abort",abort);await fd?.close();return new Response(null,{status:controller.signal.aborted||closed?409:422});}
 }};
}
