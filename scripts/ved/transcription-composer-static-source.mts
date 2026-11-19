import assert from "node:assert/strict";import {mkdtemp,writeFile,symlink,rm} from "node:fs/promises";import {join} from "node:path";import {tmpdir} from "node:os";import {createHash} from "node:crypto";
import {createImmutableComposerStaticHandler} from "../../apps/api/src/node-studio/ved-transcription-composer-static.js";
const root=await mkdtemp(join(tmpdir(),"ved-composer-static-"));const token="a".repeat(64);const bytes=Buffer.from("measured immutable fixture");const pin={path:join(root,"input"),bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),contentType:"application/octet-stream"};
const req=(path:string,authorized=true)=>new Request("http://127.0.0.1:8123"+path,{headers:authorized?{"x-ved-token":token}:{}});
try{
 await writeFile(pin.path,bytes);const handler=createImmutableComposerStaticHandler({bundle:new Map([["/render.html",pin]]),media:new Map([["a/b",pin]]),fonts:new Map([["0/0",pin]])},token);
 assert.equal((await handler.handle(req("/media/a%2Fb",false))).status,403);assert.equal((await handler.handle(req("/unknown"))).status,404);assert.equal((await handler.handle(req("/media/a%2Fb?path=/etc/passwd"))).status,404);
 for(const path of ["/render.html","/media/a%2Fb","/fonts/declared/0/0"]){const res=await handler.handle(req(path));assert.equal(res.status,200);assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes);}
 await writeFile(pin.path,Buffer.alloc(bytes.length,0));assert.equal((await handler.handle(req("/media/a%2Fb"))).status,422);await rm(pin.path);await writeFile(join(root,"target"),bytes);await symlink(join(root,"target"),pin.path);assert.equal((await handler.handle(req("/media/a%2Fb"))).status,422);
 await handler.close();assert.equal((await handler.handle(req("/render.html"))).status,409);
 console.log("TRANSCRIPTION_COMPOSER_STATIC_ACTUAL_SOURCE_FS_PASS: exactinventorybundle/media/font paths, auth403, no arbitrarypath/query, measuredhashbeforebytes, same-sizecorruption/symlink refusal, closed409; real scratchfiles no listener/browser/model/DB");
}finally{await rm(root,{recursive:true,force:true});}
