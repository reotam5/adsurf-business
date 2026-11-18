#!/usr/bin/env python3
# SOURCE ONLY. No run or dispatch is admitted by this file.
import os,pathlib,json,hashlib,subprocess,time,secrets,tarfile,signal,shutil,re
Q=pathlib.Path(__file__).resolve().parent;B=Q.parent;TEMP=pathlib.Path(os.environ['RUNNER_TEMP']).resolve();O=TEMP/'ved-peer-lock-evidence';O.mkdir(mode=0o700);nonce=secrets.token_hex(8);name='ved-peer-lock-'+nonce;T=TEMP/('ved-peer-lock-input-'+nonce);T.mkdir(mode=0o700);deadline=time.monotonic()+480;active=None;cleaning=False
IMAGE='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';LABEL='instinct.ved-peer-lock';H=lambda b:hashlib.sha256(b).hexdigest()
def identity(p):
 s=p.lstat();assert p.is_dir()and not p.is_symlink()and s.st_uid==os.geteuid();return {'device':s.st_dev,'inode':s.st_ino,'uid':s.st_uid,'mode':s.st_mode&0o777}
owner={'nonce':nonce,'name':name,'image':IMAGE,'commit':os.environ['GITHUB_SHA'],'sourceDirName':T.name,'tempIdentity':identity(T),'outputDirName':O.name}
assert re.fullmatch('[0-9a-f]{40}',owner['commit'])
with(O/'owner.json').open('x')as f:f.write(json.dumps(owner,indent=2));f.flush();os.fsync(f.fileno())
fd=os.open(O,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
report={'status':'SOURCE_ONLY_UNTIL_SEPARATELY_ADMITTED','owner':owner,'commands':[],'actualHostIdentity':{'uid':os.getuid(),'euid':os.geteuid(),'gid':os.getgid(),'egid':os.getegid(),'groups':os.getgroups()}};owned=None
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2)+'\n')
def cancelled(signum,frame):
 if not cleaning:raise InterruptedError('cancelled signal '+str(signum))
signal.signal(signal.SIGTERM,cancelled);signal.signal(signal.SIGINT,cancelled)
def cap():return sum(p.stat().st_size for root in [O,T]for p in root.rglob('*')if p.is_file()and not p.is_symlink())
def command(argv,key,seconds,require_success=True):
 global active
 limit=min(seconds,deadline-time.monotonic());assert limit>0;began=time.monotonic();a=O/(key+'.stdout');b=O/(key+'.stderr');guard=None
 with a.open('xb')as out,b.open('xb')as err:
  active=subprocess.Popen(argv,stdout=out,stderr=err,start_new_session=True,env={'PATH':'/usr/bin:/bin','HOME':str(T),'LANG':'C','LC_ALL':'C'})
  while active.poll()is None:
   if time.monotonic()-began>limit or cap()>512*1024**2:
    guard='WALL_OR_OUTPUT_CAP';os.killpg(active.pid,signal.SIGTERM)
    try:active.wait(timeout=5)
    except subprocess.TimeoutExpired:os.killpg(active.pid,signal.SIGKILL);active.wait()
    break
   time.sleep(.25)
  rc=active.returncode;active=None
 row={'argv':argv,'exit':rc,'guard':guard,'wallSeconds':time.monotonic()-began,'stdoutSHA256':H(a.read_bytes()),'stderrSHA256':H(b.read_bytes())};report['commands'].append(row);save();
 if require_success:assert rc==0 and guard is None,row
 return a

def remaining(wanted):
 left=(cleanup_deadline if cleaning else deadline)-time.monotonic();assert left>0
 return min(wanted,left)
def read(argv):return subprocess.check_output(argv,timeout=remaining(10))
def run_owned(argv):return subprocess.run(argv,check=True,timeout=remaining(10))
def verify_pins():
 rows=json.loads((B/'SOURCE-PINS.json').read_text());assert len({r['path']for r in rows})==len(rows)
 for r in rows:
  p=pathlib.PurePosixPath(r['path']);assert not p.is_absolute()and '..'not in p.parts;f=B/p;assert f.is_file()and not f.is_symlink()and f.stat().st_size==r['bytes']and H(f.read_bytes())==r['sha256']
 assert {str(p.relative_to(B))for p in B.rglob('*')if p.is_file()}=={r['path']for r in rows}|{'SOURCE-PINS.json','CONTROL-SHA256SUMS'}

def check_owned(cid,phase):
 z=json.loads(read(['docker','inspect',cid]))[0];assert z['Name']=='/'+name+'-'+phase and z['Config']['Image']==IMAGE and z['Config']['Labels'].get(LABEL)==nonce;return z

def remove(cid,phase):
 assert re.fullmatch('[0-9a-f]{64}',cid);z=check_owned(cid,phase)
 if z['State']['Running']:run_owned(['docker','stop','--time','5',cid])
 z=check_owned(cid,phase);report.setdefault('cleanupTerminalStates',[]).append({'id':cid,'phase':phase,'state':z['State']});save();assert not z['State']['Running'];run_owned(['docker','rm','--volumes',cid]);assert not read(['docker','ps','-aq','--no-trunc','--filter','name=^/'+name+'-'+phase+'$']).decode().strip()

def phase(which,script,output,extra):
 global owned
 output.mkdir(mode=0o733);os.chmod(output,0o733)
 # Only fixed shared output paths are host-created. No recursive mode/owner changes.
 if which=='generate':
  debug=output/'npm-debug';debug.mkdir(mode=0o733);os.chmod(debug,0o733)
 report.setdefault('hostCreatedOutputDirectories',[]).extend({'phase':which,'path':str(p.relative_to(T)),'identity':identity(p)}for p in ([output,output/'npm-debug']if which=='generate'else[output]));save()
 binds=[(B,'/case/input',False),(T/'npm','/case/npm',False),(T/'writer-npm','/case/writer-npm',False),(output,'/case/output',True)]+extra
 tmpfs={'/work':'rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700','/tmp':'rw,nosuid,nodev,noexec,size=67108864,mode=1777','/home/validator':'rw,nosuid,nodev,noexec,size=16777216,uid=1000,gid=1000,mode=0700','/case/cache':'rw,nosuid,nodev,noexec,size=268435456,uid=1000,gid=1000,mode=0700'}
 args=['docker','create','--pull','never','--platform','linux/amd64','--name',name+'-'+which,'--label',LABEL+'='+nonce,'--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges=true','--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','128','--log-driver','none','--ulimit','fsize=268435456:268435456','--ulimit','nofile=1024:1024']
 for at,spec in tmpfs.items():args+=['--tmpfs',at+':'+spec]
 for src,dst,rw in binds:args+=['--mount','type=bind,src='+str(src)+',dst='+dst+(''if rw else',readonly')]
 env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':'/home/validator','TMPDIR':'/tmp','LANG':'C','LC_ALL':'C','TZ':'UTC','VED_HOST_UID':str(os.geteuid())}
 for k,v in env.items():args+=['--env',k+'='+v]
 args+=['--workdir','/work','--entrypoint','node',IMAGE,'--max-old-space-size=1024','/case/input/lock-generation/'+script]
 owned=command(args,which+'-create',10).read_text().strip();assert re.fullmatch('[0-9a-f]{64}',owned);z=check_owned(owned,which);h=z['HostConfig'];assert z['Image']==report['baseImage']['Id'];assert h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and h['CapDrop']==['ALL']and h['SecurityOpt']==['no-new-privileges=true']and z['Config']['User']=='1000:1000';assert h['Memory']==h['MemorySwap']==4294967296 and h['PidsLimit']==128 and h['NanoCpus']==2000000000 and not h.get('PortBindings')and not h['PidMode']and h['IpcMode']!='host';assert h['Tmpfs']==tmpfs and h['LogConfig']['Type']=='none';assert {(x['Name'],x['Soft'],x['Hard'])for x in h['Ulimits']}=={('fsize',268435456,268435456),('nofile',1024,1024)}
 assert {(m['Source'],m['Destination'],m['RW'])for m in z['Mounts']if m['Type']=='bind'}=={(str(src),dst,rw)for src,dst,rw in binds};assert z['Config']['Entrypoint']==['node']and z['Config']['Cmd']==['--max-old-space-size=1024','/case/input/lock-generation/'+script];actual=dict(s.split('=',1)for s in z['Config']['Env']);assert set(actual)==set(env)|{'NODE_VERSION','YARN_VERSION'}and all(actual[k]==v for k,v in env.items());report[which+'Inspect']=z;save()
 command(['docker','start','--attach',owned],which+'-run',195 if which=='generate'else 45,require_success=False);z=check_owned(owned,which);report[which+'Terminal']=z['State'];save();assert report['commands'][-1]['exit']==0 and report['commands'][-1]['guard']is None and not z['State']['Running']and not z['State']['OOMKilled']and z['State']['ExitCode']==0;remove(owned,which);owned=None;verify_pins();save()

try:
 verify_pins();repo=B.parents[1];assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo,text=True).strip()==owner['commit'];assert not subprocess.check_output(['git','status','--porcelain'],cwd=repo,text=True).strip()
 for r in json.loads((B/'current-product-source-vector.json').read_text()):
  f=repo/r['path'];assert f.is_file()and not f.is_symlink()and f.stat().st_size==r['bytes']and H(f.read_bytes())==r['sha256']
 assert identity(T)==owner['tempIdentity'];pins=json.loads((Q/'input-pins.json').read_text());assert shutil.disk_usage(T).free>=2*1024**3
 mem=pathlib.Path('/proc/meminfo').read_text();assert int(next(x.split()[1]for x in mem.splitlines()if x.startswith('MemAvailable:')))*1024>=5*1024**3
 # Safe source extraction only, never package-manager execution on host.
 with tarfile.open(Q/'runtime-npm10-source.tgz','r:gz')as tar:
  for m in tar:
   p=pathlib.PurePosixPath(m.name);assert p.parts[0]=='npm'and not p.is_absolute()and '..'not in p.parts and(m.isdir()or m.isfile())
   if m.isfile():f=T/p;f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(tar.extractfile(m).read());f.chmod(0o755 if m.mode&0o111 else 0o644)
 assert {str(p.relative_to(T/'npm'))for p in(T/'npm').rglob('*')if p.is_file()}=={r['path']for r in pins['npmSource']}
 for r in pins['npmSource']:assert H((T/'npm'/r['path']).read_bytes())==r['sha256']
 writerpins=json.loads((Q/'writer-input-pins.json').read_text());assert writerpins['sourceAuthentication']=='ORIGINAL_ARCHIVE_SHA512_SAFE_CANONICAL_EXTRACTION'
 assert H((Q/'writer-npm11-original.tgz').read_bytes())==writerpins['originalArchiveSHA256']
 import base64
 assert hashlib.sha512((Q/'writer-npm11-original.tgz').read_bytes()).digest()==base64.b64decode(writerpins['originalArchiveIntegrity'].split('-',1)[1])
 seenWriter=set();writerBytes=0
 with tarfile.open(Q/'writer-npm11-original.tgz','r:gz')as tar:
  for m in tar:
   p=pathlib.PurePosixPath(m.name);assert p.parts[0]=='package'and not p.is_absolute()and '..'not in p.parts and m.name not in seenWriter and(m.isdir()or m.isfile())and not m.mode&0o7000;seenWriter.add(m.name);assert len(seenWriter)<=20000
   if m.isfile():
    writerBytes+=m.size;assert writerBytes<=64*1024**2;f=T/'writer-npm'/p.relative_to('package');f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(tar.extractfile(m).read());f.chmod(m.mode&0o777)
 assert {str(p.relative_to(T/'writer-npm'))for p in(T/'writer-npm').rglob('*')if p.is_file()}=={r['path']for r in writerpins['files']}
 for r in writerpins['files']:assert (T/'writer-npm'/r['path']).stat().st_size==r['bytes']and H((T/'writer-npm'/r['path']).read_bytes())==r['sha256']and(T/'writer-npm'/r['path']).stat().st_mode&0o777==r['mode']
 captured=T/'captured';command(['/usr/bin/python3','-B',str(Q/'prefetch-packuments.py'),str(captured),str(T/'capture-receipt.json')],'finite-packument-data-prefetch',185);shutil.copyfile(T/'capture-receipt.json',captured/'receipt.json')
 # One exact immutable base only; no unrelated pull/build or service mutation.
 probe=subprocess.run(['docker','image','inspect',IMAGE],capture_output=True,timeout=10)
 if probe.returncode:command(['docker','pull','--platform','linux/amd64',IMAGE],'base-pull',60)
 z=json.loads(read(['docker','image','inspect',IMAGE]))[0];assert z['Architecture']=='amd64'and z['Os']=='linux'and any(x.endswith('@'+IMAGE.split('@')[1])for x in z['RepoDigests']);report['baseImage']=z;save()
 cache=T/'native-cache';phase('cache','materialize-native-cache.cjs',cache,[(captured,'/case/captured',False)])
 # The lockwriter sees native cache as readonly source, copies verified bytes into its bounded disposablecache.
 generated=T/'generated';phase('generate','generate-lock.cjs',generated,[(cache,'/case/native-cache',False)])
 receipt=json.loads((generated/'lock-generation-receipt.json').read_text());assert receipt['status']=='GENERATED_CANDIDATE_LOCK_REQUIRES_FULL_GRAPH_REVIEW_NO_INSTALL_ADMISSION';assert(generated/'candidate-package-lock.json').stat().st_size<=16*1024**2
 for filename in ['candidate-package-lock.json','lock-generation-receipt.json','npm.stdout','npm.stderr']:shutil.copyfile(generated/filename,O/filename)
 command(['/usr/bin/python3','-B',str(Q/'review-graph.py'),str(Q/'stage/package-lock.json'),str(O/'candidate-package-lock.json'),str(O/'full-graph-delta.json')],'data-only-full-graph-delta',10)
 shutil.copyfile(T/'capture-receipt.json',O/'packument-capture-receipt.json');shutil.copyfile(cache/'cache-pins.json',O/'cache-pins.json');captured.rename(O/'captured-packuments');cache.rename(O/'native-cache');assert cap()<=512*1024**2;report['status']='LOCK_AND_FULL_GRAPH_CAPTURED_PENDING_INDEPENDENT_REVIEW_NO_INSTALL'
except BaseException as e:
 report['status']='STOPPED_NO_GENERATION_INSTALL_OR_ADOPTION_AUTHORITY';report['failure']={'name':type(e).__name__,'message':str(e)}
 if(T/'capture-receipt.json').is_file():shutil.copyfile(T/'capture-receipt.json',O/'failed-packument-capture-receipt.json')
finally:
 cleaning=True;cleanup_deadline=time.monotonic()+45
 if active is not None and active.poll()is None:
  os.killpg(active.pid,signal.SIGTERM)
  try:active.wait(timeout=remaining(5))
  except subprocess.TimeoutExpired:os.killpg(active.pid,signal.SIGKILL);active.wait(timeout=remaining(5))
 # Exact nonce cleanup also handles create completed but acknowledgement interrupted.
 try:
  for cid in read(['docker','ps','-aq','--no-trunc','--filter','label='+LABEL+'='+nonce]).decode().split():
   z=json.loads(read(['docker','inspect',cid]))[0];which=z['Name'].removeprefix('/'+name+'-');assert which in ['cache','generate'];remove(cid,which)
  assert not read(['docker','ps','-aq','--no-trunc','--filter','label='+LABEL+'='+nonce]).decode().strip();assert identity(T)==owner['tempIdentity'];import runpy;report['preservedEvidence']=runpy.run_path(str(Q/'preserve-evidence.py'))['preserve'](T,O,cleanup_deadline);assert report['preservedEvidence']['remainingTempCleanupEligible'];assert time.monotonic()<cleanup_deadline;shutil.rmtree(T);report['cleanup']='EXACT_NONCE_CONTAINERS_AND_IDENTIFIED_TEMP_ABSENT'
 except BaseException as e:report['cleanup']='FAILED_FALLBACK_REQUIRED';report['cleanupFailure']=str(e)
 save()
 import runpy
 runpy.run_path(str(Q/'pin-evidence.py'))['pin'](O)
raise SystemExit(0 if report['status']=='LOCK_AND_FULL_GRAPH_CAPTURED_PENDING_INDEPENDENT_REVIEW_NO_INSTALL'and report['cleanup']=='EXACT_NONCE_CONTAINERS_AND_IDENTIFIED_TEMP_ABSENT'else 1)
