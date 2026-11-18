"use strict";
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const H=b=>crypto.createHash('sha256').update(b).digest('hex');
// Only the destroyed disposable installer tree may contain these tightly scoped aliases.
// Host flat blobs and reconstructed compiler input remain single-link, with no exceptions.
function scan(root,output,phase,gate=()=>{}){
 const policy=JSON.parse(fs.readFileSync(__dirname+'/allowed-native-link-groups.json')),targets=new Set(JSON.parse(fs.readFileSync(__dirname+'/overlay-manifest.json')).map(a=>a.path));
 const r={status:'SCANNING_NOT_WRITE_PERMISSION',phase,root,regularFiles:0,directories:0,symlinks:0,groups:[],rejections:[],measured:true},rows=new Map(),byinode=new Map(),digest=crypto.createHash('sha256');
 function save(){const text=JSON.stringify(r,null,2);assert(Buffer.byteLength(text)<=1024*1024,'topology evidence1MiBcap');fs.writeFileSync(output,text);}
 function reject(reason,entry){assert(r.rejections.length<64,'topology rejection64cap');r.rejections.push({reason,entry});}
 function walk(d){for(const n of fs.readdirSync(d).sort()){gate();const f=path.join(d,n),s=fs.lstatSync(f),rel=path.relative(root,f),a={path:rel,kind:s.isSymbolicLink()?'symlink':s.isDirectory()?'directory':s.isFile()?'regular':'special',device:s.dev,inode:s.ino,nlink:s.nlink,uid:s.uid,gid:s.gid,mode:s.mode&4095,bytes:s.size};digest.update(JSON.stringify(a)+'\n');assert(rows.size<200000,'topology entry200000cap '+JSON.stringify(a));rows.set(rel,a);
 if(a.kind==='directory'){r.directories++;walk(f);}else if(a.kind==='symlink'){r.symlinks++;}else if(a.kind==='regular'){r.regularFiles++;if(a.nlink!==1){const key=a.device+':'+a.inode;assert(byinode.size<64||byinode.has(key),'topology group64cap '+JSON.stringify(a));const group=byinode.get(key)||[];assert(group.length<16,'topology alias16cap '+JSON.stringify(a));group.push(a);byinode.set(key,group);}}else reject('NON_REGULAR_NON_DIRECTORY_NON_SYMLINK',a);
 }}
 try{
 assert(path.resolve(root)==='/work/product'&&fs.realpathSync(root)===root);const st=fs.lstatSync(root);assert(st.isDirectory()&&!st.isSymbolicLink());walk(root);
 for(const group of byinode.values()){
  const paths=group.map(a=>a.path).sort(),expected=policy.groups.find(a=>JSON.stringify(a.paths)===JSON.stringify(paths));const got={paths,entries:group,accepted:false};r.groups.push(got);
  if(!expected){reject('UNREVIEWED_ALIAS_PATH_GROUP',got);continue;}
  if(group.some(a=>a.nlink!==2||a.nlink!==group.length||a.device!==st.dev||a.uid!==1000||a.gid!==1000||a.mode!==493||a.bytes!==expected.bytes||targets.has(a.path))){reject('ALIAS_NOT_EXACT_TWO_CONTAINED_REVIEWED_NATIVE_FILES',got);continue;}
  got.hashes=paths.map(p=>({path:p,sha256:H(fs.readFileSync(root+'/'+p))}));if(got.hashes.some(a=>a.sha256!==expected.sha256)){reject('NATIVE_ALIAS_BYTES_DRIFT',got);continue;}got.accepted=true;
 }
 for(const p of targets){const a=rows.get(p);if(!a||a.kind!=='regular'||a.nlink!==1)reject('DECLARATION_TARGET_NOT_REGULAR_SINGLE_LINK',a||{path:p,missing:true});}
 r.topologySHA256=digest.digest('hex');r.status=r.rejections.length?'PREWRITE_TOPOLOGY_REJECTED':'ONLY_MEASURED_CONTAINED_REVIEWED_NATIVE_ALIAS_GROUPS';save();assert.equal(r.rejections.length,0,'topology rejected: '+JSON.stringify(r.rejections[0]));return{report:r,rows};
 }catch(e){r.status='PREWRITE_TOPOLOGY_REJECTED';r.failure={name:e.name,message:e.message};save();throw e;}
}
function same(st,a){assert(a&&a.kind==='regular'&&st.isFile()&&!st.isSymbolicLink()&&st.dev===a.device&&st.ino===a.inode&&st.nlink===a.nlink&&st.uid===a.uid&&st.gid===a.gid&&(st.mode&4095)===a.mode&&st.size===a.bytes,'regular inode/stat changed since topology scan');}
module.exports={scan,same};
