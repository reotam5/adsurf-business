'use strict';
// Fixed cleanup-only helper. Descriptor-anchored Linux /proc/self/fd paths emulate
// dirfd-relative operations with leaf O_NOFOLLOW. No shell, npm or product imports.
const fs=require('node:fs'),assert=require('node:assert/strict');
const until=Number(process.argv[1]);assert(Number.isFinite(until)&&Date.now()<until);assert.equal(process.getuid(),1000);assert.equal(process.getgid(),1000);assert.deepEqual(process.getgroups(),[1000]);
let pieces=[],size=0;const chunk=Buffer.alloc(16384);while(true){const n=fs.readSync(0,chunk,0,chunk.length,null);if(!n)break;size+=n;assert(size<=8*1024**2);pieces.push(Buffer.from(chunk.subarray(0,n)));}
const plan=JSON.parse(Buffer.concat(pieces).toString('utf8'));assert.equal(plan.format,'EXACT_NONCE_STAGE_CONTENTS_ONLY_V1');assert(/^[0-9a-f]{16}$/.test(plan.nonce));assert(typeof plan.failedCleanupOnly==='boolean');assert(plan.rows.length<=50000&&plan.top.length<=50000);if(plan.failedCleanupOnly)assert.equal(plan.rows.length,0);
const C=fs.constants,root=fs.openSync('/stage',C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW),anchor=fd=>'/proc/self/fd/'+fd;
const identity=s=>({device:s.dev,inode:s.ino,uid:s.uid,gid:s.gid,mode:s.mode&511});
const meta=s=>({...identity(s),size:s.size,nlink:s.nlink,mtimeNS:Math.round(s.mtimeMs*1e6),ctimeNS:Math.round(s.ctimeMs*1e6)});
function gate(){assert(Date.now()<until,'original cleanup deadline');}
function cleanupBudget(count,depth){assert(Number.isSafeInteger(count)&&count>=0&&count<=50000,'cleanup streaming entry ceiling');assert(Number.isSafeInteger(depth)&&depth>=0&&depth<=128,'cleanup depth work ceiling');}
let enumerated=0;
function names(fd){const result=[],dir=fs.opendirSync(anchor(fd));try{let entry;while((entry=dir.readSync())!==null){gate();cleanupBudget(++enumerated,0);nameCheck(entry.name);result.push(entry.name);}}finally{dir.closeSync();}return result.sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));}
function sameIdentity(s,want){assert.deepEqual(identity(s),want);}
for(const field of ['device','inode','uid','gid','mode'])assert(Number.isSafeInteger(plan.root[field]));sameIdentity(fs.fstatSync(root),plan.root);assert.equal(fs.readlinkSync(anchor(root)),'/stage');assert(!process.getgroups().includes(plan.root.gid),'0757 group precedence');const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(l=>l.split(' ')[4]);assert(mounts.includes('/stage')&&!mounts.some(m=>m.startsWith('/stage/')),'nested cleanup mount');
const expected=new Map(plan.rows.map(a=>[a.path,a]));assert.equal(expected.size,plan.rows.length);const visited=new Set();let bytes=0,files=0,dirs=0,links=0;
function nameCheck(n){assert(typeof n==='string'&&n.length>0&&n!=='.'&&n!=='..'&&!n.includes('/')&&!n.includes('\0'));}
function check(fd,n,rel){gate();cleanupBudget(visited.size,rel.split('/').length);nameCheck(n);const s=fs.lstatSync(anchor(fd)+'/'+n,{bigint:true});assert.equal(Number(s.dev),plan.root.device);assert.equal(Number(s.uid),1000);assert.equal(Number(s.gid),1000);let want=expected.get(rel);if(plan.failedCleanupOnly){assert(!want);want={path:rel,kind:s.isSymbolicLink()?'link':s.isDirectory()?'directory':'regular',identity:{device:Number(s.dev),inode:Number(s.ino),uid:Number(s.uid),gid:Number(s.gid),mode:Number(s.mode&511n),size:Number(s.size),nlink:Number(s.nlink),mtimeNS:s.mtimeNs.toString(),ctimeNS:s.ctimeNs.toString()}};if(s.isSymbolicLink())want.target=fs.readlinkSync(anchor(fd)+'/'+n);expected.set(rel,want);}assert(want&&!visited.has(rel));visited.add(rel);assert(visited.size<=50000,'cleanup work ceiling not success layout');for(const [k,v]of Object.entries(want.identity)){const have={device:s.dev,inode:s.ino,uid:s.uid,gid:s.gid,mode:s.mode&511n,nlink:s.nlink,size:s.size,mtimeNS:s.mtimeNs,ctimeNS:s.ctimeNs}[k];assert.equal(have.toString(),String(v),'cleanup object drift '+rel+' '+k);}
 if(s.isSymbolicLink()){links++;assert.equal(fs.readlinkSync(anchor(fd)+'/'+n),want.target);assert.equal(want.kind,'link');}
 else if(s.isDirectory()){dirs++;assert.equal(want.kind,'directory');const child=fs.openSync(anchor(fd)+'/'+n,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{const opened=fs.fstatSync(child,{bigint:true});assert.equal(opened.dev,s.dev);assert.equal(opened.ino,s.ino);assert.equal(opened.uid,s.uid);assert.equal(opened.gid,s.gid);for(const sub of names(child))check(child,sub,rel+'/'+sub);}finally{fs.closeSync(child);}}
 else{assert(s.isFile()&&Number(s.nlink)===1); /* Cleanup never reads content or applies build byte/mode caps. */files++;bytes+=Number(s.size);assert.equal(want.kind,'regular');}
 assert(files+dirs+links<=50000,'cleanup work ceiling');
}
const actualtop=names(root);assert.deepEqual(actualtop,plan.top);for(const n of plan.top)check(root,n,n);assert.equal(visited.size,expected.size);
enumerated=0;let removed=0;
function remove(fd,n,rel){gate();nameCheck(n);const target=anchor(fd)+'/'+n,s=fs.lstatSync(target),want=expected.get(rel);assert(want);assert.equal(s.dev,plan.root.device);assert.equal(s.ino,want.identity.inode);assert.equal(s.uid,1000);assert.equal(s.gid,1000);
 if(s.isDirectory()&&!s.isSymbolicLink()){const child=fs.openSync(target,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{const inside=fs.fstatSync(child);assert.equal(inside.ino,s.ino);assert.equal(inside.dev,s.dev);for(const sub of names(child))remove(child,sub,rel+'/'+sub);}finally{fs.closeSync(child);}fs.rmdirSync(target);}
 else{assert(s.isFile()||s.isSymbolicLink());fs.unlinkSync(target);}removed++;
}
assert.deepEqual(names(root),plan.top);for(const n of plan.top)remove(root,n,n);assert.equal(removed,expected.size);sameIdentity(fs.fstatSync(root),plan.root);assert.deepEqual(names(root),[]);fs.closeSync(root);process.stdout.write(JSON.stringify({status:'EXACT_STAGE_CONTENTS_REMOVED_NORMAL_HELPER_EXIT_REQUIRED',nonce:plan.nonce,removed})+'\n');
