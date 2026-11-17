# Finite isolated npm-ci acquisition, SOURCE ONLY until input/command review.
import os,sys,time,signal,subprocess,json,pathlib,shutil,hashlib
R=pathlib.Path(sys.argv[1]);LOCK=sys.argv[2];assert R.is_absolute()and R.resolve()==R and R.is_dir()
assert hashlib.sha256((R/'package-lock.json').read_bytes()).hexdigest()==LOCK
assert not(R/'node_modules').exists()
C=R.parent/(R.name+'-install-state-a2');C.mkdir(mode=0o700);(C/'home').mkdir();(C/'tmp').mkdir();(C/'cache').mkdir()
(C/'empty-user.npmrc').write_text('');(C/'empty-global.npmrc').write_text('')
OUT=C/'install.log';floor=2*1024**3;cap=4*1024**3
assert shutil.disk_usage(R).free>=9*1024**3
mem=lambda:next(int(x.split()[1])*1024 for x in pathlib.Path('/proc/meminfo').read_text().splitlines()if x.startswith('MemAvailable:'))
assert mem()>=5*1024**3
node=os.environ['CI_NODE_BINARY'];npm=os.environ['CI_NPM_BINARY'];assert pathlib.Path(node).is_file()and pathlib.Path(npm).is_file()
E={'PATH':str(pathlib.Path(node).parent)+':/usr/bin:/bin','HOME':str(C/'home'),'TMPDIR':str(C/'tmp'),'TMP':str(C/'tmp'),'TEMP':str(C/'tmp'),'LANG':'C','LC_ALL':'C','NPM_CONFIG_CACHE':str(C/'cache'),'NPM_CONFIG_USERCONFIG':str(C/'empty-user.npmrc'),'NPM_CONFIG_GLOBALCONFIG':str(C/'empty-global.npmrc'),'NPM_CONFIG_REGISTRY':'https://registry.npmjs.org/','NPM_CONFIG_AUDIT':'false','NPM_CONFIG_FUND':'false','NPM_CONFIG_IGNORE_SCRIPTS':'true','PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD':'1'}
cmd=[npm,'ci','--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org/']
start=time.monotonic();p=None;reason=None;stop=False;groupClosed=False
for sg in [signal.SIGTERM,signal.SIGINT,signal.SIGHUP]:
 signal.signal(sg,lambda *_:globals().__setitem__('stop',True))
from custody import layout
installLayout=layout(json.loads((R/'package-lock.json').read_text()))
dependencyRoots=[R/'node_modules']+[R/p for p in installLayout['containers'] if p.endswith('/node_modules')]
mutableRoots=[C/'cache',C/'tmp']+dependencyRoots
workspaceLinks={str(R/p):R/meta['resolved'] for p,meta in json.loads((R/'package-lock.json').read_text())['packages'].items() if meta.get('link')}
liveRaces={'count':0,'sample':[]}
def mutable(path):
 q=pathlib.Path(path)
 return any(q==root or q.is_relative_to(root) for root in mutableRoots)
def record_race(path):
 liveRaces['count']+=1
 rel=str(pathlib.Path(path).relative_to(R.parent))
 if len(liveRaces['sample'])<20 and rel not in liveRaces['sample']:liveRaces['sample'].append(rel[:300])
def error_summary(e):
 name=getattr(e,'filename',None)
 if name:
  q=pathlib.Path(name)
  name=str(q.relative_to(R.parent)) if q.is_relative_to(R.parent) else '[outside-owned-root]'
 return type(e).__name__+':'+str(name or '[no-path]')[:300]
def size(live=False):
 total=0
 def vanished(e,path):
  if live and isinstance(e,FileNotFoundError) and mutable(path):record_race(path);return
  raise e
 def walk_error(e):vanished(e,e.filename or R.parent)
 for root in [C]+dependencyRoots:
  # Pre-install dependency roots may not exist yet, including in a failed attempt.
  try:
   root.lstat();assert not root.is_symlink(),'install_root_symlink'
  except FileNotFoundError:
   if live and mutable(root):record_race(root);continue
   raise
  for b,ds,fs in os.walk(root,onerror=walk_error):
   for name in ds:
    q=pathlib.Path(b)/name
    try:
     st=q.lstat()
     if q.is_symlink():
      assert str(q) in workspaceLinks and q.resolve()==workspaceLinks[str(q)].resolve(),'install_directory_symlink'
    except FileNotFoundError as e:vanished(e,q)
   for f in fs:
    q=pathlib.Path(b)/f
    try:
     st=q.lstat()
     if q.is_symlink():
      # npm .bin symlinks are expected; all other file symlinks fail here.
      assert q.is_relative_to(R) and q.parent.name=='.bin' and q.resolve().is_relative_to(R) and q.resolve().is_file(),'install_file_symlink'
      continue
     total+=st.st_size
    except FileNotFoundError as e:vanished(e,q)
 return total
try:
 with OUT.open('xb')as log:
  p=subprocess.Popen(cmd,cwd=R,env=E,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True,close_fds=True)
  # WNOWAIT retains leader identity until final group teardown signals are finished.
  while True:
   ended=os.waitid(os.P_PID,p.pid,os.WEXITED|os.WNOHANG|os.WNOWAIT)
   if ended:break
   if stop:reason='cancelled'
   elif time.monotonic()-start>420:reason='active_timeout'
   elif OUT.stat().st_size>16*1024**2:reason='log_cap'
   elif shutil.disk_usage(R).free<floor:reason='disk_floor'
   elif mem()<2*1024**3:reason='memory_floor'
   elif size(live=True)>cap:reason='install_cap'
   if reason:break
   time.sleep(.5)
except Exception as e:
 reason='monitor_or_execution_exception:'+error_summary(e)
finally:
 if p:
  # Signal only our own retained, unreaped process group; no census-derived signaling.
  try:os.killpg(p.pid,signal.SIGTERM)
  except ProcessLookupError:pass
  time.sleep(1)
  try:os.killpg(p.pid,signal.SIGKILL)
  except ProcessLookupError:pass
  # Read-only census of OUR retained group; never turns discovered PIDs into signal targets.
  def members():
   rows=[]
   for proc in pathlib.Path('/proc').iterdir():
    if not proc.name.isdigit():continue
    try:
     raw=(proc/'stat').read_text();fields=raw[raw.rindex(')')+2:].split()
     if int(fields[2])==p.pid:rows.append((int(proc.name),fields[0]))
    except FileNotFoundError:continue
   return rows
  try:
   end=time.monotonic()+10
   while any(pid!=p.pid and state!='Z' for pid,state in members()):
    if time.monotonic()>end:raise RuntimeError('live_owned_group_survivor')
    time.sleep(.1)
   rc=p.wait(timeout=10)
   end=time.monotonic()+10
   while members():
    if time.monotonic()>end:raise RuntimeError('owned_group_not_absent')
    time.sleep(.1)
   groupClosed=True
  except Exception as e:
   reason='group_gate:'+str(e);rc=p.wait(timeout=10)
 else:rc=None
 try:
  assert OUT.stat().st_size<=16*1024**2,'final_log_cap'
  assert size()<=cap,'final_install_cap'
  assert shutil.disk_usage(R).free>=floor,'final_disk_floor'
  assert mem()>=2*1024**3,'final_memory_floor'
 except Exception as e:reason='final_resource_guard:'+str(e)
 changed=hashlib.sha256((R/'package-lock.json').read_bytes()).hexdigest()!=LOCK
 result={'reason':reason,'rc':rc,'lockChanged':changed,'elapsed':time.monotonic()-start,'bytes':size(),'free':shutil.disk_usage(R).free,'memAvailable':mem(),'command':cmd,'groupClosed':groupClosed,'liveSamplingRaces':liveRaces,'success':rc==0 and not reason and not changed and groupClosed}
 (C/'result.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
if not result['success']:sys.exit(2)
