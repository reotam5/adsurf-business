'use strict';
// Unexecuted source. Only a separately reviewed disposable install copy may be a target.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const Q=path.resolve(__dirname),H=b=>crypto.createHash('sha256').update(b).digest('hex');
function safe(root,relative){assert(!path.isAbsolute(relative)&&!relative.split('/').some(x=>x==='..'||x==='.'||x===''));const f=path.join(root,relative);let current=root;for(const part of relative.split('/').slice(0,-1)){current=path.join(current,part);const st=fs.lstatSync(current);assert(st.isDirectory()&&!st.isSymbolicLink(),'overlay ancestor must be a real directory '+current);}return f;}
function vector(root){const rootStat=fs.lstatSync(root);const out=[{path:'',kind:'directory',mode:rootStat.mode&511,uid:rootStat.uid,gid:rootStat.gid,device:rootStat.dev,inode:rootStat.ino}];function walk(d){for(const n of fs.readdirSync(d).sort()){const p=path.join(d,n),st=fs.lstatSync(p),relative=path.relative(root,p);if(st.isSymbolicLink()){out.push({path:relative,kind:'symlink',target:fs.readlinkSync(p),uid:st.uid,gid:st.gid,device:st.dev,inode:st.ino});}else if(st.isDirectory()){out.push({path:relative,kind:'directory',mode:st.mode&511,uid:st.uid,gid:st.gid,device:st.dev,inode:st.ino});walk(p);}else{assert(st.isFile()&&st.nlink===1);out.push({path:relative,kind:'regular',bytes:st.size,mode:st.mode&511,uid:st.uid,gid:st.gid,sha256:H(fs.readFileSync(p))});}}}walk(root);return out;}
function apply(root,output){
 assert(path.resolve(root)==='/work/product'&&fs.lstatSync(root).isDirectory()&&!fs.lstatSync(root).isSymbolicLink());root=fs.realpathSync(root);assert(root==='/work/product','overlay root must be the owned disposable install path');
 const rows=JSON.parse(fs.readFileSync(Q+'/overlay-manifest.json'));assert(rows.length===19&&new Set(rows.map(x=>x.path)).size===19);
 const packages=[['node_modules/drizzle-orm','0.45.4'],['node_modules/@workflow/core','5.3.0'],['node_modules/@huggingface/transformers','3.8.1']];
 for(const [relative,version]of packages){const p=safe(root,relative+'/package.json');assert.equal(JSON.parse(fs.readFileSync(p)).version,version);}
 const before=vector(root),bymap=new Map(before.map(x=>[x.path,x]));
 // Check ALL inputs and replacement bytes before the first write; no best-effort partial patch.
 const prepared=rows.map(x=>{assert(x.path.endsWith('.d.ts'));const f=safe(root,x.path),b=fs.readFileSync(f),after=fs.readFileSync(Q+'/overlays/after/'+x.path),st=fs.lstatSync(f);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&b.length===x.beforeBytes&&H(b)===x.beforeSHA256);assert(after.length===x.afterBytes&&H(after)===x.afterSHA256);return{x,f,after,mode:st.mode&511};});
 for(const {x,f,after,mode}of prepared){const temp=f+'.ved-overlay-exclusive';const fd=fs.openSync(temp,'wx',mode);try{fs.fchmodSync(fd,mode);fs.writeFileSync(fd,after);}finally{fs.closeSync(fd);}fs.renameSync(temp,f);assert.equal(H(fs.readFileSync(f)),x.afterSHA256);}
 const after=vector(root),amap=new Map(after.map(x=>[x.path,x]));assert.deepEqual([...bymap.keys()],[...amap.keys()]);const intended=new Map(rows.map(x=>[x.path,x]));
 for(const [p,b]of bymap){const a=amap.get(p),x=intended.get(p);if(x){assert.equal(a.kind,'regular');assert.equal(a.mode,b.mode);assert.equal(a.uid,b.uid);assert.equal(a.gid,b.gid);assert.equal(a.bytes,x.afterBytes);assert.equal(a.sha256,x.afterSHA256);}else{assert.deepEqual(a,b,'unlisted runtime/source/link change '+p);}}
 // On any failure the whole disposable install must be destroyed. Never reuse a partially overlaid tree.
 const report={status:'EXACT_19_DECLARATION_OVERLAY_PENDING_CONTRACT_COMPILER_REVIEW',before,after,changes:rows,runtimeAndAllOtherBytesInvariant:true,productAdopted:false};fs.writeFileSync(output,JSON.stringify(report,null,2));return report;
}
module.exports={apply,safe,vector};
if(require.main===module){try{assert(process.getuid()===1000);apply(process.argv[2],process.argv[3]);}catch(e){console.error(e.stack);process.exitCode=1;}}
