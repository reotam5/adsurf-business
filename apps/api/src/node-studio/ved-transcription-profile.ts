// Bounded traversal of a NEW claim-private browser profile, never a user's
// browser directory. Call cleanup ONLY after irreversible producer stop proof.
import {constants} from "node:fs";
import {open,lstat,readdir,unlink,rmdir} from "node:fs/promises";
import {join} from "node:path";
export async function inspectOrCleanComposerProfile(root:string,options:{maxBytes:number;cleanup?:boolean}):Promise<number>{
 if(!root.startsWith("/")||!Number.isSafeInteger(options.maxBytes)||options.maxBytes<0)throw new Error("Invalid composer profile budget");let count=0;
 async function visit(path:string,depth:number):Promise<number>{if(depth>32||++count>100_000)throw new Error("Composer profile traversal bound exceeded");const before=await lstat(path);if(before.isSymbolicLink()){if(options.cleanup)await unlink(path);return Math.max(before.size,before.blocks*512);}
  if(before.isDirectory()){const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{const pinned=await fd.stat();if(pinned.dev!==before.dev||pinned.ino!==before.ino)throw new Error("Composer profile directory changed");let bytes=0;for(const name of await readdir(path)){try{bytes+=await visit(join(path,name),depth+1);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}if(!options.cleanup&&bytes>options.maxBytes)throw new Error("Composer profile byte budget exceeded");}const after=await lstat(path);if(after.dev!==before.dev||after.ino!==before.ino)throw new Error("Composer profile root changed");if(options.cleanup)await rmdir(path);return bytes;}finally{await fd.close();}}
  if(!before.isFile()&&!before.isSocket())throw new Error("Composer profile special file refused");const bytes=Math.max(before.size,before.blocks*512);if(options.cleanup)await unlink(path);else if(bytes>options.maxBytes)throw new Error("Composer profile byte budget exceeded");return bytes;
 }
 try{return await visit(root,0);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT"&&options.cleanup)return 0;throw error;}
}
