'use strict';
// SOURCE ONLY. No executor is admitted. Requires a separately reviewed native npm cache input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const Q='/case/input/lock-generation',W='/work/product',O='/case/output',H=b=>crypto.createHash('sha256').update(b).digest('hex');
const pins=JSON.parse(fs.readFileSync(Q+'/input-pins.json'));
function tree(root){const out=[];function walk(d){for(const name of fs.readdirSync(d).sort()){const f=path.join(d,name),st=fs.lstatSync(f);assert(!st.isSymbolicLink()&&(st.isDirectory()||st.isFile()));if(st.isDirectory())walk(f);else{assert(st.nlink===1);const b=fs.readFileSync(f);out.push({path:path.relative(root,f),bytes:b.length,sha256:H(b)});}}}walk(root);return out;}
function copy(root,dest,rows){for(const r of rows){assert(!path.isAbsolute(r.path)&&!r.path.split('/').some(x=>!x||x==='..'||x==='.'));const b=fs.readFileSync(root+'/'+r.path);assert(b.length===r.bytes&&H(b)===r.sha256);const f=dest+'/'+r.path;fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:'wx',mode:0o644});}}
let beforeVector=null;
const report={status:'NOT_STARTED',phase:'ORDINARY_NPM11_18_WRITER_RUNTIME_NPM10_UNCHANGED_OFFLINE_LOCK_ONLY_NOT_INSTALL_OR_ADOPTION',commands:[]};
try{
 assert(process.getuid()===1000&&process.getgid()===1000&&JSON.stringify(process.getgroups())==='[1000]');
 assert.equal(process.version,pins.nodeVersion);
 assert(!process.env.NODE_OPTIONS&&!process.env.NODE_PATH);assert.equal(process.execArgv.join(' '),'--max-old-space-size=1024');
 const sort=rows=>rows.slice().sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const actualStage=tree(Q+'/stage');assert.deepEqual(sort(actualStage),sort(pins.stage));
 fs.mkdirSync(W,{recursive:false});copy(Q+'/stage',W,pins.stage);
 const npmTree=tree('/case/npm');assert.deepEqual(sort(npmTree.map(r=>({path:r.path,sha256:r.sha256}))),sort(pins.npmSource));assert.equal(JSON.parse(fs.readFileSync('/case/npm/package.json')).version,pins.npmVersion); // no loader/preload/guard mutation
 const wp=JSON.parse(fs.readFileSync(Q+'/writer-input-pins.json'));assert.equal(wp.sourceAuthentication,'ORIGINAL_ARCHIVE_SHA512_SAFE_CANONICAL_EXTRACTION');assert.equal(wp.version,'11.18.0');assert.equal(JSON.parse(fs.readFileSync('/case/writer-npm/package.json')).version,wp.version);assert.deepEqual(sort(tree('/case/writer-npm')),sort(wp.files.map(({path,bytes,sha256})=>({path,bytes,sha256}))));for(const r of wp.files)assert.equal(fs.lstatSync('/case/writer-npm/'+r.path).mode&0o777,r.mode);
 const seed=JSON.parse(fs.readFileSync('/case/native-cache/cache-pins.json'));
 assert.equal(seed.format,'NATIVE_NPM11_18_PACKUMENT_CACHE_V1'); // Format label is not execution authority.
 assert.equal(seed.writerNpmVersion,'11.18.0');assert.equal(seed.cacacheVersion,'20.0.4');assert.equal(seed.writerPinsSHA256,H(fs.readFileSync(Q+'/writer-input-pins.json')));assert.equal(seed.registry,'https://registry.npmjs.org/');assert(seed.fullMetadata===true&&seed.noTarballs===true);
 assert(seed.files.length>0&&seed.files.length<=20000&&seed.files.reduce((n,r)=>n+r.bytes,0)<=256*1024**2);
 const cacheRows=tree('/case/native-cache/files');assert.deepEqual(sort(cacheRows),sort(seed.files));fs.mkdirSync('/case/cache',{recursive:true});copy('/case/native-cache/files','/case/cache',seed.files);
 const before=tree(W);beforeVector=before;const manifest=JSON.parse(fs.readFileSync(W+'/package.json'));assert(!fs.existsSync(W+'/node_modules'));
 const argv=['/case/writer-npm/bin/npm-cli.js','install','--package-lock-only','--offline','--full-metadata','--ignore-scripts','--no-audit','--no-fund','--no-progress','--fetch-retries=0','--registry=https://registry.npmjs.org/','--cache=/case/cache','--userconfig='+Q+'/config/user.npmrc','--globalconfig='+Q+'/config/global.npmrc'];
 const began=Date.now(),x=cp.spawnSync(process.execPath,argv,{cwd:W,timeout:180000,maxBuffer:8*1024**2,killSignal:'SIGKILL',encoding:'utf8',env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:'/home/validator',TMPDIR:'/tmp',LANG:'C',LC_ALL:'C',TZ:'UTC',NODE_OPTIONS:'--max-old-space-size=1024'}});
 fs.writeFileSync(O+'/npm.stdout',x.stdout??'');fs.writeFileSync(O+'/npm.stderr',x.stderr??'');report.commands.push({argv:[process.execPath,...argv],exit:x.status,signal:x.signal,error:x.error?.message,wallMilliseconds:Date.now()-began});
 assert(!x.error&&!x.signal&&x.status===0,'cache miss or other npm failure: STOP, no retry, no network fallback, no automatic seed expansion');
 assert(!fs.existsSync(W+'/node_modules'),'lockonly unexpectedly installed node_modules');const after=tree(W);assert.deepEqual(before.map(x=>x.path),after.map(x=>x.path));
 for(const r of before)if(r.path!=='package-lock.json')assert.deepEqual(after.find(x=>x.path===r.path),r);
 const lock=JSON.parse(fs.readFileSync(W+'/package-lock.json'));assert.equal(lock.lockfileVersion,3);for(const[k,v]of Object.entries(pins.candidateDirectPeers)){assert.equal(manifest.devDependencies[k],v);assert.equal(lock.packages[''].devDependencies[k],v);assert.equal(lock.packages['node_modules/'+k]?.version,v);}
 fs.copyFileSync(W+'/package-lock.json',O+'/candidate-package-lock.json',fs.constants.COPYFILE_EXCL);report.before=before;report.after=after;report.seedManifestSHA256=H(fs.readFileSync('/case/native-cache/cache-pins.json'));report.status='GENERATED_CANDIDATE_LOCK_REQUIRES_FULL_GRAPH_REVIEW_NO_INSTALL_ADMISSION';
}catch(e){report.status='STOPPED_NO_LOCK_OR_INSTALL_ADOPTION';report.failure={name:e.name,message:e.message};process.exitCode=1;}finally{
 // Evidence collection is independent of success; no failed tree may become an install input.
 const finalEvidence={scope:'TERMINAL_WORKINGTREE_AND_DEBUG_EVIDENCE_NOT_ADOPTION',workingTree:{status:'UNVERIFIED'},debugLogs:[]};
 try{finalEvidence.workingTree.rootExists=fs.existsSync(W);if(fs.existsSync(W)){const st=fs.lstatSync(W);assert(st.isDirectory()&&!st.isSymbolicLink());finalEvidence.workingTree.nodeModules={exists:fs.existsSync(W+'/node_modules'),lstatPresent:!!fs.lstatSync(W+'/node_modules',{throwIfNoEntry:false})};finalEvidence.workingTree.files=tree(W);finalEvidence.workingTree.status='MEASURED';finalEvidence.workingTree.before=beforeVector;}}catch(e){finalEvidence.workingTree={status:'UNVERIFIABLE',failure:{name:e.name,message:e.message}};}
 try{const dir='/case/cache/_logs',dst=O+'/npm-debug';const dstStat=fs.lstatSync(dst);assert(dstStat.isDirectory()&&!dstStat.isSymbolicLink()&&dstStat.uid===Number(process.env.VED_HOST_UID)&&(dstStat.mode&0o777)===0o733);let total=0;const names=fs.existsSync(dir)?fs.readdirSync(dir).sort():[];assert(names.length<=32,'debuglog count cap');for(let i=0;i<names.length;i++){const f=path.join(dir,names[i]),st=fs.lstatSync(f);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1);const take=Math.min(st.size,2*1024**2,8*1024**2-total);assert(take>=0);const fd=fs.openSync(f,'r');const b=Buffer.alloc(take);let got;try{got=fs.readSync(fd,b,0,take,0);}finally{fs.closeSync(fd);}const data=b.subarray(0,got),name=String(i).padStart(3,'0')+'.log';fs.writeFileSync(dst+'/'+name,data,{flag:'wx'});total+=data.length;finalEvidence.debugLogs.push({sourceName:names[i],path:'npm-debug/'+name,originalBytes:st.size,retainedBytes:data.length,complete:data.length===st.size,sha256:H(data)});}}catch(e){finalEvidence.debugFailure={name:e.name,message:e.message};}
 fs.writeFileSync(O+'/terminal-workingtree-debug.json',JSON.stringify(finalEvidence,null,2));report.terminalEvidenceSHA256=H(fs.readFileSync(O+'/terminal-workingtree-debug.json'));fs.writeFileSync(O+'/lock-generation-receipt.json',JSON.stringify(report,null,2));}

