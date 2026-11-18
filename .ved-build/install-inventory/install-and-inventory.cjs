'use strict';
// Source preparation only. This entry has not been launched.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const Q='/case/input',R='/work/product',O='/case/output',H=b=>crypto.createHash('sha256').update(b).digest('hex');
const pins=JSON.parse(fs.readFileSync(Q+'/pins.json')),reference=JSON.parse(fs.readFileSync(Q+'/prior-installed-input-pins.json')),selection=JSON.parse(fs.readFileSync(Q+'/package-selection-reference.json')),registry=JSON.parse(fs.readFileSync(Q+'/registry-source-custody.json'));
const report={status:'RUNNING',scope:'all-workspace normal dependency install and byte/native-selection inventory only',projectCompilerInvocations:0,projectBuildInvocations:0,allInstalledFiles:[],productionOmitDevProved:false,lockAdopted:false,commands:[],nativeFiles:[],symlinks:[],packages:[],files:[]};
const save=()=>fs.writeFileSync(O+'/inventory.json',JSON.stringify(report,null,2));
const deadline=Date.now()+510000;let selectedBytes=0,exportBytes=0,nativeBytes=0;
function gate(){assert(Date.now()<deadline,'inner wall deadline');}
function stage(root){const out=[];function walk(d){for(const n of fs.readdirSync(d).sort()){if(n==='node_modules')continue;const f=path.join(d,n),s=fs.lstatSync(f);assert(!s.isSymbolicLink(),'source symlink');if(s.isDirectory())walk(f);else{assert(s.isFile());const b=fs.readFileSync(f);out.push({path:path.relative(root,f),bytes:b.length,sha256:H(b)});}}}walk(root);return out;}
function noResidual(){const pids=fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n));assert.deepEqual(pids,['1'],'unexpected surviving process after npm/metadata command');return pids;}
async function run(name,argv,seconds){
 gate();const a=fs.openSync(O+'/'+name+'.stdout','wx'),b=fs.openSync(O+'/'+name+'.stderr','wx'),start=Date.now();
 const row={name,argv,ownership:'detached owned child process group within this container',pid:null,termSent:false,killSent:false};report.commands.push(row);save();
 let p,exited=false,termTimer,killTimer,reapTimer;
 try{
  const outcome=await new Promise((resolve,reject)=>{
   p=cp.spawn(argv[0],argv.slice(1),{cwd:R,env:process.env,stdio:['ignore',a,b],detached:true});row.pid=p.pid;save();
   const stop=sig=>{if(!exited&&p.pid){try{process.kill(-p.pid,sig);row[sig==='SIGTERM'?'termSent':'killSent']=true;save();}catch(e){if(e.code!=='ESRCH'){row.signalError=e.message;save();}}}};
   termTimer=setTimeout(()=>{row.timedOut=true;stop('SIGTERM');killTimer=setTimeout(()=>{stop('SIGKILL');reapTimer=setTimeout(()=>reject(new Error('owned child not reaped after TERM/KILL, outer container deadline remains final bound')),2000);},5000);},Math.min(seconds*1000,deadline-Date.now()));
   p.once('error',reject);p.once('close',(exit,signal)=>{exited=true;resolve({exit,signal});});
  });Object.assign(row,outcome);assert(!row.timedOut&&!row.signal&&row.exit===0,'command failed '+name);
 }catch(e){row.error={name:e.name,message:e.message};throw e;}
 finally{clearTimeout(termTimer);clearTimeout(killTimer);clearTimeout(reapTimer);row.wallMilliseconds=Date.now()-start;fs.closeSync(a);fs.closeSync(b);save();}
 report.residualProcesses=noResidual();return fs.readFileSync(O+'/'+name+'.stdout','utf8');
}
function exportFile(rel,b){exportBytes+=b.length;assert(exportBytes<=64*1024**2,'delta export cap');const d=O+'/changed-input-bytes/'+rel;fs.mkdirSync(path.dirname(d),{recursive:true});if(!fs.existsSync(d))fs.writeFileSync(d,b,{flag:'wx'});}
function selected(f,n){return /\.d\.(?:ts|mts|cts)$/.test(n)||n.endsWith('.json')||(f.includes('/typescript/')&&n.endsWith('.js'))||(f.includes('/typescript/bin/')&&n==='tsc');}
function effectiveMountEvidence(phase){
 const raw=fs.readFileSync('/proc/self/mountinfo','utf8');fs.writeFileSync(O+'/mountinfo.'+phase,raw);fs.writeFileSync(O+'/process-status.'+phase,fs.readFileSync('/proc/self/status'));
 const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
 const mounts=raw.trim().split('\n').map(line=>{const [a,b]=line.split(' - '),f=a.split(' '),g=b.split(' ');return {mountpoint:unescape(f[4]),vfsOptions:f[5].split(','),filesystem:g[0],superOptions:g[2].split(',')};});
 const uid=process.getuid(),gid=process.getgid(),groups=process.getgroups(),st=fs.lstatSync('/work');report.effectiveMountEvidence??={};report.effectiveMountEvidence[phase]={uid,gid,groups,workPath:{canonical:fs.realpathSync('/work'),mode:st.mode&4095,uid:st.uid,gid:st.gid,directory:st.isDirectory(),symlink:st.isSymbolicLink()},mounts};save();
 assert.equal(uid,1000);assert.equal(gid,1000);assert.deepEqual(groups,[1000]);assert(st.isDirectory()&&!st.isSymbolicLink());assert.equal(fs.realpathSync('/work'),'/work');assert.equal(st.mode&4095,0o700);assert.equal(st.uid,1000);assert.equal(st.gid,1000);
 const work=mounts.find(m=>m.mountpoint==='/work');assert(work&&work.filesystem==='tmpfs');assert.deepEqual(work.vfsOptions,['rw','nosuid','nodev','relatime']);for(const v of ['size=3145728k','mode=700','uid=1000','gid=1000'])assert(work.superOptions.includes(v));
 for(const mountpoint of ['/tmp','/case/cache','/home/validator']){const m=mounts.find(m=>m.mountpoint===mountpoint);assert(m&&m.filesystem==='tmpfs');assert.deepEqual(m.vfsOptions,['rw','nosuid','nodev','noexec','relatime']);}
 if(phase==='terminal'&&report.effectiveMountEvidence.startup){assert.deepEqual(report.effectiveMountEvidence.terminal,report.effectiveMountEvidence.startup);assert.equal(raw,fs.readFileSync(O+'/mountinfo.startup','utf8'));}
}
async function main(){try{
 effectiveMountEvidence('startup');
 assert.equal(process.pid,1);assert.equal(process.version,'v22.23.5');assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');assert.equal(process.env.ONNXRUNTIME_NODE_INSTALL_CUDA,'skip');assert.equal(process.env.npm_config_ignore_scripts,'false');assert.equal(process.env.npm_config_offline,'true');
 for(const [key,relative]of [['npm_config_userconfig','config/user.npmrc'],['npm_config_globalconfig','config/global.npmrc']]){assert.equal(process.env[key],Q+'/'+relative);const file=Q+'/'+relative;assert(fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink());assert.equal(fs.readFileSync(file).length,0);}assert.notEqual(process.env.npm_config_userconfig,process.env.npm_config_globalconfig);
 assert.equal(JSON.parse(fs.readFileSync('/case/npm/package.json')).version,'10.9.9');
 for(const p of pins.npmSource)assert.equal(H(fs.readFileSync('/case/npm/'+p.path)),p.sha256,p.path);for(const p of JSON.parse(fs.readFileSync(Q+'/runtime-mode-pins.json')))assert.equal(fs.statSync('/case/'+p.path).mode&511,p.mode,p.path);
 assert.equal(H(fs.readFileSync(Q+'/stage/package-lock.json')),'362da90b07c6a66176d74170f8c645dabe6d9ec283c3fa1393957e4031e197f7');assert.deepEqual(stage(Q+'/stage'),pins.stageBefore);fs.mkdirSync(R);fs.cpSync(Q+'/stage',R,{recursive:true,errorOnExist:true,force:false});assert.deepEqual(stage(R),pins.stageBefore);
 // Product lifecycle event scripts do not exist in this exact consumer input.
 const events=['preinstall','install','postinstall','prepublish','preprepare','prepare','postprepare'];
 report.workspaceLifecycle=[];
 for(const rel of ['package.json','apps/api/package.json','apps/web/package.json','packages/opencut-core/package.json','vendor/opencut-wasm/package.json']){const p=JSON.parse(fs.readFileSync(R+'/'+rel));const found=Object.fromEntries(events.filter(e=>p.scripts?.[e]).map(e=>[e,p.scripts[e]]));report.workspaceLifecycle.push({path:rel,events:found});assert.equal(Object.keys(found).length,0,'unexpected product lifecycle command');}
 report.platform={node:process.version,nodeSHA256:H(fs.readFileSync(process.execPath)),versions:process.versions,osRelease:fs.readFileSync('/etc/os-release','utf8'),muslLoaders:fs.readdirSync('/lib').filter(n=>n.startsWith('ld-musl-')),glibcVersionRuntime:process.report.getReport().header.glibcVersionRuntime??null};
 report.seedPrefetch=JSON.parse(fs.readFileSync('/case/prefetch-receipt.json'));assert.equal(report.seedPrefetch.status,'ALL_LOCK_TARBALLS_AUTHENTICATED_NO_HOOKS_EXECUTED');assert.equal(report.seedPrefetch.rows.length,1256);
 report.sourceBefore=stage(R);report.npmSourceFiles=pins.npmSource.length;report.npmVersion=(await run('npm-version',['node','/case/npm/bin/npm-cli.js','--version'],10)).trim();assert.equal(report.npmVersion,'10.9.9');
 // Ordinary all-workspace ci. No ignore-scripts, omit flags, platform forcing or extra toolchain.
 await run('npm-ci',['node','/case/npm/bin/npm-cli.js','ci','--foreground-scripts','--no-audit','--no-fund','--loglevel=verbose'],420);
 await capture(false);assert.equal(report.blockedNestedFallbacks.length,0,'required nested npm fallback was blocked before unsupported command load');
 report.deltaExportBytes=exportBytes;report.nativeBytesHashed=nativeBytes;report.residualProcesses=noResidual();report.status='NORMAL_INSTALL_INVENTORY_CAPTURED_PENDING_INDEPENDENT_DELTA_REVIEW';
}catch(e){report.status='BLOCKED_INSTALL_OR_INVENTORY';report.failure={name:e.name,message:e.message,stack:e.stack};process.exitCode=1;}
finally{try{effectiveMountEvidence('terminal');}catch(e){report.mountEvidenceFailure={name:e.name,message:e.message};report.status='BLOCKED_INSTALL_OR_INVENTORY';process.exitCode=1;}if(report.status!=='NORMAL_INSTALL_INVENTORY_CAPTURED_PENDING_INDEPENDENT_DELTA_REVIEW'){try{await capture(true);}catch(e){report.partialCaptureFailure={name:e.name,message:e.message};}report.status='BLOCKED_INSTALL_OR_INVENTORY';}save();console.log(JSON.stringify({status:report.status,selectedInputCount:report.selectedInputCount,deltaCounts:report.comparison?{missing:report.comparison.missing.length,extra:report.comparison.extra.length,changed:report.comparison.changed.length}:null,nativeFileCount:report.nativeFiles.length}));}}
async function capture(partial){
report.partialCapture=partial;report.captureErrors=[];report.files=[];report.allInstalledFiles=[];report.nativeFiles=[];report.symlinks=[];report.packages=[];selectedBytes=0;exportBytes=0;nativeBytes=0;const captureDeadline=Math.min(deadline,Date.now()+(partial?30000:90000));const captureGate=()=>assert(Date.now()<captureDeadline,'bounded capture deadline');const attempt=(name,fn)=>{try{return fn();}catch(e){report.captureErrors.push({name,error:e.message});return null;}};
 report.sourceAfter=attempt('sourceAfter',()=>stage(R));report.sourceUnchanged=JSON.stringify(report.sourceAfter)===JSON.stringify(report.sourceBefore);if(!partial)assert(report.sourceUnchanged,'input mutation outside dependency dirs');
 for(const x of selection){const f=R+'/'+x.path+'/package.json';let row={path:x.path,lock:x.lock,priorPresent:x.priorPresent,present:fs.existsSync(f),priorManifestSHA256:x.priorManifestSHA256};if(row.present){try{const b=fs.readFileSync(f),p=JSON.parse(b);assert.equal(p.version,x.lock.version,'lock package version drift '+x.path);Object.assign(row,{manifestSHA256:H(b),name:p.name,version:p.version,scripts:p.scripts??{},os:p.os??null,cpu:p.cpu??null,libc:p.libc??null});}catch(e){row.readFailure=e.message;}}report.packages.push(row);}
 // Retain installed lock in full, including actual flags/platform-filtered records.
 attempt('hiddenLock',()=>{fs.copyFileSync(R+'/node_modules/.package-lock.json',O+'/installed-hidden-package-lock.json');report.hiddenLockSHA256=H(fs.readFileSync(O+'/installed-hidden-package-lock.json'));});
 attempt('source manifests',()=>{fs.mkdirSync(O+'/terminal-source',{recursive:true});for(const pin of pins.stageBefore){const f=R+'/'+pin.path;if(fs.existsSync(f)&&pin.path.endsWith('.json')){const dst=O+'/terminal-source/'+pin.path;fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(f,dst);}}});
 report.hookSource=[];for(const group of registry){for(const key of group.lockPaths){const present=fs.existsSync(R+'/'+key+'/package.json');if(!present){report.hookSource.push({path:key,present:false,reason:'not installed, terminal logs/selection remain review evidence'});continue;}const rows=[];for(const pin of group.files){const f=R+'/'+key+'/'+pin.path;if(!fs.existsSync(f)){rows.push({path:pin.path,status:'MISSING'});continue;}const b=attempt('hook source '+key+'/'+pin.path,()=>fs.readFileSync(f));if(b===null){rows.push({path:pin.path,status:'UNREADABLE'});continue;}rows.push({path:pin.path,status:H(b)===pin.sha256&&b.length===pin.bytes?'EXACT_REGISTRY_SOURCE':'CHANGED',actualSHA256:H(b)});}report.hookSource.push({path:key,present:true,registryIntegrity:group.integrity,files:rows});}}
 report.hookOutcomes=attempt('hook outcome reconciliation',()=>{
 const stdout=fs.existsSync(O+'/npm-ci.stdout')?fs.readFileSync(O+'/npm-ci.stdout','utf8'):'',stderr=fs.existsSync(O+'/npm-ci.stderr')?fs.readFileSync(O+'/npm-ci.stderr','utf8'):'';
 const lines=(stdout+'\n'+stderr).split(/\r?\n/),events=lines.filter(line=>/^npm (?:info|verbose|silly) run |^> .+ (?:preinstall|install|postinstall)|^npm (?:verbose|silly) reify failed optional dependency/.test(line));
 fs.writeFileSync(O+'/hook-event-lines.json',JSON.stringify(events,null,2));
 const runs=[],active=new Map(),unpaired=[];
 for(const line of stderr.split(/\r?\n/)){
  const start=/^npm info run (\S+) (preinstall|install|postinstall) ((?:node_modules|apps|packages)\/\S+) (.*)$/.exec(line);
  if(start){const row={id:start[1],event:start[2],path:start[3],command:start[4],terminal:null};const key=row.id+' '+row.event;if(active.has(key))unpaired.push(active.get(key));active.set(key,row);runs.push(row);continue;}
  const finish=/^npm info run (\S+) (preinstall|install|postinstall) \{ (.*) \}$/.exec(line);
  if(finish){const key=finish[1]+' '+finish[2],row=active.get(key),code=/code: (null|undefined|-?\d+)/.exec(finish[3]),signal=/signal: (null|undefined|'[^']*')/.exec(finish[3]);const terminal={code:code&&/^-?\d+$/.test(code[1])?Number(code[1]):null,signal:signal?signal[1]:null,raw:finish[3]};if(row){row.terminal=terminal;active.delete(key);}else unpaired.push({id:finish[1],event:finish[2],terminal});}
 }
 report.parsedHookRuns=runs;report.unpairedHookEvents=[...unpaired,...active.values()];
 const outcomes=selection.filter(x=>x.lock.hasInstallScript).map(x=>{const present=fs.existsSync(R+'/'+x.path+'/package.json'),actualRuns=runs.filter(y=>y.path===x.path),failed=actualRuns.some(y=>y.terminal&&(y.terminal.code!==0||y.terminal.signal!=='null')),complete=actualRuns.length>0&&actualRuns.every(y=>y.terminal&&y.terminal.code===0&&y.terminal.signal==='null');return {path:x.path,optional:x.lock.optional??false,priorPresent:x.priorPresent,present,actualRuns,status:failed?(x.lock.optional?'OPTIONAL_HOOK_FAILED':'REQUIRED_HOOK_FAILED'):complete?'HOOKS_RECORDED_EXIT_ZERO_PENDING_SOURCE_REVIEW':!present&&x.lock.os&&!x.lock.os.includes('linux')?'LOCK_PLATFORM_FILTERED':present?'PRESENT_WITHOUT_COMPLETE_HOOK_TERMINAL_EVIDENCE':'ABSENT_WITHOUT_COMPLETE_HOOK_TERMINAL_EVIDENCE',npmCiExit:report.commands.find(c=>c.name==='npm-ci')?.exit??null,eventLog:'hook-event-lines.json',actualLogsRequired:true};});
 report.optionalHookFailures=outcomes.filter(x=>x.status==='OPTIONAL_HOOK_FAILED');return outcomes;
 });
 report.partialResidualProcesses=attempt('residual process observation',()=>fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n)));

 save();
 const before=new Map(reference.files.map(x=>[x.path,x])),actual=new Map();
 function walk(d){if(!fs.existsSync(d))return;for(const n of fs.readdirSync(d).sort()){captureGate();const f=path.join(d,n),s=fs.lstatSync(f),rel=path.relative(R,f);if(s.isSymbolicLink()){const target=fs.readlinkSync(f),resolved=fs.realpathSync(f);assert(resolved.startsWith(R+'/'),'dependency link escapes product');report.symlinks.push({path:rel,target,realpath:resolved});continue;}if(s.isDirectory()){walk(f);continue;}assert(s.isFile(),'unexpected dependency special entry');
   if(selected(f,n)){const b=fs.readFileSync(f),row={path:rel,bytes:b.length,sha256:H(b)};actual.set(rel,row);selectedBytes+=b.length;assert(actual.size<=40000&&selectedBytes<=256*1024**2,'selected byte/count guard');if(before.get(rel)?.sha256!==row.sha256||before.get(rel)?.bytes!==row.bytes)exportFile(rel,b);}
   const fd=fs.openSync(f,'r'),head=Buffer.alloc(64);let read;try{read=fs.readSync(fd,head,0,64,0);}finally{fs.closeSync(fd);}const hasher=crypto.createHash('sha256'),input=fs.openSync(f,'r'),chunk=Buffer.alloc(1024*1024);try{let count;while((count=fs.readSync(input,chunk,0,chunk.length,null))>0){captureGate();hasher.update(chunk.subarray(0,count));}}finally{fs.closeSync(input);}assert(report.allInstalledFiles.length<200000,'full file count guard');report.allInstalledFiles.push({path:rel,bytes:s.size,sha256:hasher.digest('hex'),mode:s.mode&511});const elf=read>=4&&head.subarray(0,4).equals(Buffer.from([127,69,76,70])),wasm=read>=4&&head.subarray(0,4).equals(Buffer.from([0,97,115,109]));
   if(elf||wasm||/\.node$|\.so(?:\.|$)|\.dylib$|\.dll$|\.exe$/.test(n)){assert(s.size<=256*1024**2,'individual native file cap');nativeBytes+=s.size;assert(nativeBytes<=1536*1024**2&&report.nativeFiles.length<4000,'native byte/count guard');const b=fs.readFileSync(f);report.nativeFiles.push({path:rel,bytes:b.length,sha256:H(b),mode:s.mode&511,format:elf?'ELF':wasm?'WASM':'native-extension',elfClass:elf?head[4]:null,elfMachine:elf?head.readUInt16LE(18):null});}
 }}
 for(const d of ['node_modules','apps/web/node_modules','apps/api/node_modules','packages/opencut-core/node_modules'])attempt('walk '+d,()=>walk(R+'/'+d));
 report.files=[...actual.values()].sort((a,b)=>a.path.localeCompare(b.path));report.selectedInputBytes=selectedBytes;report.selectedInputCount=actual.size;report.actualInstalledInputVectorSHA256=H(JSON.stringify(report.files));report.referenceVectorSHA256=H(fs.readFileSync(Q+'/prior-installed-input-pins.json'));
 report.comparison={missing:reference.files.filter(r=>!actual.has(r.path)),extra:report.files.filter(r=>!before.has(r.path)),changed:report.files.filter(r=>before.has(r.path)&&(r.sha256!==before.get(r.path).sha256||r.bytes!==before.get(r.path).bytes)),unchanged:report.files.filter(r=>before.get(r.path)?.sha256===r.sha256&&before.get(r.path)?.bytes===r.bytes).length,automaticApproval:false};
 if(!partial){assert(report.captureErrors.length===0,'capture errors, do not accept inventory');assert(!report.packages.some(x=>x.readFailure),'package version/manifest errors');assert(!report.hookSource.some(x=>x.present&&x.files.some(f=>f.status!=='EXACT_REGISTRY_SOURCE')),'registry source changed before terminal inventory');}report.nestedNpmRequests=attempt('nested npm outcomes',()=>fs.existsSync(O+'/nested-npm-requests.jsonl')?fs.readFileSync(O+'/nested-npm-requests.jsonl','utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x)):[]);report.blockedNestedFallbacks=report.nestedNpmRequests?.filter(x=>!x.allowed)??[];
 report.fullInstalledVectorSHA256=H(JSON.stringify(report.allInstalledFiles));report.completeRuntimeHistoricalComparisonAvailable=false;report.nativeSelectionComparison={presenceChanges:report.packages.filter(x=>x.present!==x.priorPresent),manifestChanges:report.packages.filter(x=>x.present&&x.priorPresent&&x.manifestSHA256!==x.priorManifestSHA256),oldNativeBinaryHashesAvailable:false,claim:'Package presence/manifest/lock selectors compared. Native byte vector is a NEW measured baseline, not historical binary equality or loadability proof.'};

}
main().catch(e=>{report.status='BLOCKED_UNHANDLED';report.unhandled={name:e.name,message:e.message};save();process.exitCode=1;});
