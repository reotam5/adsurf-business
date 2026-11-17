# Exact branch-only private candidate coordinator. No deployment/account APIs.
import os,sys,json,hashlib,pathlib,tarfile,shutil,subprocess,time,signal
P=pathlib.Path(__file__).resolve().parent;T=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-modal-v3';assert not T.exists();T.mkdir(mode=0o700)
cancelled=False
def cancel(*_):
 global cancelled
 cancelled=True
for sg in[signal.SIGTERM,signal.SIGINT,signal.SIGHUP]:signal.signal(sg,cancel)
h=lambda p:hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()
assert h(P/'del-inputs.tgz')=='cbe4f32eaa6b1e741385dccaac70821cef1f07e4ecbb3ec36cac40eafac3e4d2'
assert h(P/'private-build.mjs')=='48c580e259ddb0434f056c8f9a72922f6c92e983d16f588a4e8cb52e49c81f5f'
M=json.loads((P/'source-manifest.json').read_text());allowedFiles={'accepted-del-inputs/'+x['path']for x in M['files']};allowedDirs={'accepted-del-inputs'}
for f in allowedFiles:
 allowedDirs.update(str(p)for p in pathlib.PurePosixPath(f).parents if str(p)!='.')
X=T/'input';X.mkdir()
with tarfile.open(P/'del-inputs.tgz')as a:
 seen=set()
 for x in a.getmembers():
  assert x.name not in seen;seen.add(x.name)
  assert x.name.rstrip('/')in(allowedDirs if x.isdir()else allowedFiles),'archive_shape'
  q=pathlib.PurePosixPath(x.name);assert q.parts and q.parts[0]=='accepted-del-inputs';assert not q.is_absolute()and'..'not in q.parts and(x.isfile()or x.isdir())and not x.issym()and not x.islnk()
 assert {x.name for x in a.getmembers()if x.isfile()}==allowedFiles
 a.extractall(X,filter='data')
R=X/'accepted-del-inputs';expected={x['path']:x for x in M['files']};assert len(expected)==3017
assert {str(p.relative_to(R))for p in R.rglob('*')if p.is_file()}==set(expected)
for rel,x in expected.items():assert(R/rel).stat().st_size==x['bytes']and h(R/rel)==x['sha256']
overlay=['apps/web/src/pages/account.tsx','apps/web/src/editor/veil-dialog.tsx','apps/web/src/style.css']
for rel in overlay:shutil.copyfile(P/'overlay'/rel,R/rel)
def vector(base,exclude_modules=False):
 rows={}
 for p in base.rglob('*'):
  rel=p.relative_to(base)
  if exclude_modules and rel.parts[0]=='node_modules':continue
  st=p.lstat()
  if p.is_symlink():
   target=p.resolve();assert target.is_relative_to(R.resolve()),'external_symlink';rows[str(rel)]=['link',os.readlink(p)]
  elif p.is_dir():rows[str(rel)]=['dir',st.st_mode&0o777]
  else:
   assert p.is_file()and st.st_nlink==1,'nonordinary';rows[str(rel)]=['file',st.st_mode&0o777,st.st_size,h(p)]
 return rows
pre=vector(R,True);assert not list(R.rglob('.npmrc'))
L=R/'package-lock.json';assert h(L)=='140442ba7371cee14e081de0560b4b2d602d48c7fa0567686b8c5ddb6f88097c'
for k,v in json.loads(L.read_text())['packages'].items():
 u=v.get('resolved','')
 if u.startswith('http'):assert u.startswith('https://registry.npmjs.org/')and v.get('integrity')
admission={'workspaceDevice':P.stat().st_dev,'tempDevice':T.stat().st_dev,'freeBytes':shutil.disk_usage(T).free,'memAvailableBytes':next(int(x.split()[1])*1024 for x in pathlib.Path('/proc/meminfo').read_text().splitlines()if x.startswith('MemAvailable:'))}
print('CI_ADMISSION_BEFORE_ASSERT',json.dumps(admission),flush=True)
assert admission['workspaceDevice']==admission['tempDevice'],'separate_filesystem_unqualified'
assert admission['freeBytes']>=9*1024**3
# Covers ALL tmp paths explicitly passed to npm/node/esbuild. No ambient host tmp.
def auxiliary_guard():
 tmpRoots=[T/'tmp',T/'input'/'accepted-del-inputs-install-state-a2'/'tmp']
 tmpBytes=sum(p.stat().st_size for base in tmpRoots if base.exists()for p in base.rglob('*')if p.is_file()and not p.is_symlink())
 logBytes=sum(p.stat().st_size for p in T.rglob('*.log')if p.is_file()and not p.is_symlink())
 assert tmpBytes<=512*1024**2,'tmp_cap'
 assert logBytes<=64*1024**2,'all_logs_cap'
 return {'tmpBytes':tmpBytes,'logBytes':logBytes}

assert subprocess.check_output([str(pathlib.Path(os.environ['NODE_BINARY']).resolve()),'-p','process.versions.node'],text=True).split('.')[0]=='22'
mem=lambda:next(int(x.split()[1])*1024 for x in pathlib.Path('/proc/meminfo').read_text().splitlines()if x.startswith('MemAvailable:'))
assert mem()>=5*1024**3
# Installer owns its group and independent external timeout; env contains NO credentials/config tokens.
node=str(pathlib.Path(os.environ['NODE_BINARY']).resolve());assert pathlib.Path(node).is_file();node_dir=str(pathlib.Path(node).parent);npm=str(pathlib.Path(os.environ['NPM_BINARY']).resolve());assert pathlib.Path(npm).is_file()
def tool(p):
 q=pathlib.Path(p);st=q.lstat();assert q.resolve()==q and q.is_file()and not q.is_symlink()and st.st_nlink==1;return{'path':str(q),'bytes':st.st_size,'sha256':h(q)}
toolPre={'node':tool(node),'npm':tool(npm)}
clean={'PATH':node_dir+':/usr/bin:/bin','LANG':'C','LC_ALL':'C','HOME':str(T/'home'),'TMPDIR':str(T/'tmp'),'TMP':str(T/'tmp'),'TEMP':str(T/'tmp')};(T/'home').mkdir();(T/'tmp').mkdir()
py=sys.executable
clean['CI_NODE_BINARY']=node;clean['CI_NPM_BINARY']=npm
# Coordinator cancellation is relayed to owned installer. Installer owns/reaps npm group.
installer=None
try:
 installer=subprocess.Popen(['/usr/bin/timeout','--signal=TERM','--kill-after=40','480',py,'-B',str(P/'install_guard.py'),str(R),h(L)],env=clean,close_fds=True)
 deadline=time.monotonic()+530
 while installer.poll() is None:
  auxiliary_guard()
  if cancelled:
   installer.terminate();break
  assert time.monotonic()<deadline,'installer_phase_deadline'
  time.sleep(.2)
except Exception:
 if installer and installer.poll() is None:installer.terminate()
 raise
finally:
 if installer:
  try: irc=installer.wait(timeout=45)
  except subprocess.TimeoutExpired:installer.kill();irc=installer.wait(timeout=10)
auxiliary_guard()
assert not cancelled and irc==0,'installer_failed_or_cancelled'
assert {'node':tool(node),'npm':tool(npm)}==toolPre,'postinstall_tool_drift'
assert vector(R,True)==pre,'source_vector_drift'
# Dynamic Linux dependency custody from exact locked install; no copied Mac native binaries.
pins=[]
for name,entry in [('vite','dist/node/index.js'),('@vitejs/plugin-react','dist/index.js')]:
 root=R/'node_modules'/name;pkg=root/'package.json';e=root/entry
 pins.append({'name':name,'entry':str(e),'entrySha256':h(e),'package':str(pkg),'packageSha256':h(pkg)})
pin=T/'dependency-pins.json';pin.write_text(json.dumps(pins))
installed=vector(R/'node_modules')
assert len(installed)<120000
assert subprocess.check_output([node,'-p','process.versions.node'],env=clean,text=True).split('.')[0]=='22'
OUT=T/'verified';cache=T/'cache';OUT.mkdir();log=T/'build.log'
# Normal, unchanged direct Vite config. Retained own group, no API/provider/deploy calls.
cmd=[node,str(P/'private-build.mjs'),str(R),str(OUT),str(cache),str(pin)];env=dict(clean,VITE_API_URL='')
p=None;start=time.monotonic();rc=None;why=None
try:
 with log.open('xb')as f:
  p=subprocess.Popen(cmd,env=env,cwd=R,start_new_session=True,close_fds=True,stdin=subprocess.DEVNULL,stdout=f,stderr=subprocess.STDOUT)
  while True:
   if os.waitid(os.P_PID,p.pid,os.WEXITED|os.WNOHANG|os.WNOWAIT):break
   if cancelled:why='cancelled'
   if time.monotonic()-start>480:why='build_timeout'
   if mem()<2*1024**3:why='memory_floor'
   auxiliary_guard()
   if shutil.disk_usage(T).free<2*1024**3:why='disk_floor'
   if log.stat().st_size>16*1024**2:why='log_cap'
   used=sum(p.stat().st_size for base in[OUT,cache]if base.exists()for p in base.rglob('*')if p.is_file())
   if used>1024**3:why='output_cache_cap'
   if why:break
   time.sleep(.5)
finally:
 if p:
  for sg in [signal.SIGTERM,signal.SIGKILL]:
   try:os.killpg(p.pid,sg)
   except ProcessLookupError:pass
   time.sleep(.2)
  def members():
   rows=[]
   for proc in pathlib.Path('/proc').iterdir():
    if not proc.name.isdigit():continue
    try:
     text=(proc/'stat').read_text();f=text[text.rindex(')')+2:].split()
     if int(f[2])==p.pid:rows.append((int(proc.name),f[0]))
    except FileNotFoundError:continue
   return rows
  end=time.monotonic()+10
  while any(pid!=p.pid and state!='Z' for pid,state in members()):
   assert time.monotonic()<end,'owned_group_live_survivor';time.sleep(.1)
  rc=p.wait(timeout=10)
  end=time.monotonic()+10
  while members():
   assert time.monotonic()<end,'owned_group_not_absent';time.sleep(.1)
auxiliary_guard()
assert rc==0 and why is None and not cancelled,(rc,why)
assert {'node':tool(node),'npm':tool(npm)}==toolPre,'postbuild_tool_drift'
assert sum(p.stat().st_size for base in[OUT,cache]if base.exists()for p in base.rglob('*')if p.is_file())<=1024**3
assert mem()>=2*1024**3 and shutil.disk_usage(T).free>=2*1024**3 and log.stat().st_size<=16*1024**2
assert log.read_text().count('PRIVATE_WEB_BUILD_DONE')==1
assert(OUT/'index.html').is_file()and(OUT/'favicon.png').is_file()
assert vector(R,True)==pre,'source_vector_drift'
assert vector(R/'node_modules')==installed,'installed_vector_drift'
rows=[];total=0
for p in OUT.rglob('*'):
 assert not p.is_symlink()
 if p.is_file():
  assert p.stat().st_nlink==1;total+=p.stat().st_size;rows.append({'path':str(p.relative_to(OUT)),'bytes':p.stat().st_size,'sha256':h(p)})
assert len(rows)<5000 and total<1024**3
# ONLY verified dist + bounded receipts, never workspace/environment/npm cache/private config/logs.
assert not cancelled,'cancelled_before_artifact'
A=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-modal-v3-artifact';assert not A.exists();A.mkdir();assert A.stat().st_dev==OUT.stat().st_dev;OUT.rename(A/'dist')
(A/'manifest.json').write_text(json.dumps({'complete':False,'kind':'private-build-only','sourceManifestSHA':h(P/'source-manifest.json'),'lockSHA':h(L),'dependencyPins':pins,'verifiedToolPreIdentity':toolPre,'nodeVersion':subprocess.check_output([node,'--version'],env=clean,text=True).strip(),'files':rows,'totalBytes':total,'buildRC':rc,'admission':admission,'finalAuxiliary':auxiliary_guard()},indent=2)+'\n')
assert shutil.disk_usage(A).free>=3*1024**3,'postartifact_disk_floor'
print('DEL_PRIVATE_CANDIDATE_VERIFIED',len(rows),total)
