#!/usr/bin/env python3
"""REVIEW ONLY. One bounded compiler/bundle control. Never deployment."""
import pathlib,subprocess,json,hashlib,os,time,signal,shutil,secrets
R=pathlib.Path.cwd();Q=R/'.ved-build/lane-a';O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-lane-a-evidence';O.mkdir();start=time.monotonic();deadline=start+900;nonce=secrets.token_hex(8);tag='ved-lane-a:'+nonce;label='instinct.ved-lane-a='+nonce;owned=[];report={'status':'RUNNING','notDeployment':True,'stages':[],'cleanup':[],'nonce':nonce,'commit':os.environ['GITHUB_SHA']}
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
E=O/'qualification';E.mkdir(mode=0o733);os.chmod(E,0o733)
def evidence_bytes():return sum(f.stat().st_size for f in E.rglob('*')if f.is_file()and not f.is_symlink())
def call(argv,name):
 left=deadline-time.monotonic();assert left>0,'900s build/runtime deadline';stdout=O/(name+'.stdout');stderr=O/(name+'.stderr');began=time.time();guard=None
 with stdout.open('wb')as out,stderr.open('wb')as err:
  p=subprocess.Popen(argv,stdout=out,stderr=err,start_new_session=True,env=dict(os.environ,DOCKER_BUILDKIT='0'))
  while p.poll()is None:
   if time.monotonic()>deadline or shutil.disk_usage(O).free<2*1024**3 or stdout.stat().st_size+stderr.stat().st_size>16*1024**2 or evidence_bytes()>512*1024**2:
    guard='wall/disk/output';os.killpg(p.pid,signal.SIGTERM)
    try:p.wait(timeout=10)
    except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait()
    break
   time.sleep(.5)
 row={'argv':argv,'exit':p.returncode,'startedUnixSeconds':began,'endedUnixSeconds':time.time(),'guardStop':guard,'stdout':stdout.name,'stderr':stderr.name,'stdoutSHA256':hashlib.sha256(stdout.read_bytes()).hexdigest(),'stderrSHA256':hashlib.sha256(stderr.read_bytes()).hexdigest()};report['stages'].append(row);save();return row
try:
 memraw=pathlib.Path('/proc/meminfo').read_text();available=int(next(x.split()[1]for x in memraw.splitlines()if x.startswith('MemAvailable:')))*1024;report['admission']={'rawMeminfo':memraw,'availableBytes':available,'diskFreeBytes':shutil.disk_usage(O).free,'requiredMemoryBytes':5*1024**3,'requiredDiskBytes':12*1024**3};save();assert available>=5*1024**3 and shutil.disk_usage(O).free>=12*1024**3
 rows=json.loads((Q/'product-vector.json').read_text())
 for r in rows:
  f=R/r['path'];b=f.read_bytes();assert not f.is_symlink()and len(b)==r['bytes']and hashlib.sha256(b).hexdigest()==r['sha256']
 expected=set(json.loads((Q/'prior-tracked.json').read_text()))|{str(f.relative_to(R))for f in Q.rglob('*')if f.is_file()};tracked=set(subprocess.check_output(['git','ls-files','-z']).decode().rstrip('\0').split('\0'));assert tracked==expected,{'missing':sorted(expected-tracked),'extra':sorted(tracked-expected)}
 report['productFilesVerified']=len(rows);report['sourceVectorSHA256']=hashlib.sha256((Q/'product-vector.json').read_bytes()).hexdigest();save()
 # Controls manifest is verified by the workflow before this process. Product Dockerfile remains untouched.
 build=call(['docker','build','--force-rm','--platform','linux/amd64','--file',str(Q/'Dockerfile.qualification'),'--target','compiler-input','--memory','4g','--memory-swap','4g','--cpu-period','100000','--cpu-quota','200000','--label',label,'-t',tag,'.'],'input-image');assert build['exit']==0 and not build['guardStop']
 base=json.loads(subprocess.check_output(['docker','image','inspect','node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'],timeout=10))[0];report['baseImage']=base;inspect=json.loads(subprocess.check_output(['docker','image','inspect',tag],timeout=10))[0];assert inspect['Architecture']=='amd64'and inspect['Os']=='linux';report['inputImage']=inspect;save();postraw=pathlib.Path('/proc/meminfo').read_text();postram=int(next(z.split()[1]for z in postraw.splitlines()if z.startswith('MemAvailable:')))*1024;postdisk=shutil.disk_usage(O).free;report['postBuildAdmission']={'rawMeminfo':postraw,'availableBytes':postram,'diskFreeBytes':postdisk,'requiredMemoryBytes':5*1024**3,'requiredDiskBytes':4*1024**3,'diskRationale':'512MiB evidence +16MiB logs +2GiB guard floor +1520MiB margin; input image already built','failedGates':(['postbuild_memory_below_5GiB']if postram<5*1024**3 else[])+(['postbuild_disk_below_4GiB']if postdisk<4*1024**3 else[])};save();assert not report['postBuildAdmission']['failedGates'],report['postBuildAdmission']['failedGates'];expiry=int((time.time()+max(0,deadline-time.monotonic()-30))*1000)
 cid=subprocess.check_output(['docker','create','--name','ved-lane-a-'+nonce,'--label',label,'--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','256','--network','none','--read-only','--user','1000:1000','--tmpfs','/tmp:rw,nosuid,nodev,size=1073741824,mode=1777','--mount','type=bind,src='+str(E)+',dst=/evidence','--cap-drop','ALL','--security-opt','no-new-privileges=true','--env','NODE_OPTIONS=--max-old-space-size=3072','--env','QUAL_DEADLINE_UNIX_MS='+str(expiry),tag]).decode().strip();owned.append(cid);x=json.loads(subprocess.check_output(['docker','inspect',cid]))[0];assert x['Image']==inspect['Id']and x['Config']['Labels'].get('instinct.ved-lane-a')==nonce;h=x['HostConfig'];assert h['Memory']==4294967296 and h['MemorySwap']==4294967296 and h['NanoCpus']==2000000000 and h['PidsLimit']==256 and h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and h['CapDrop']==['ALL']and x['Config']['User']=='1000:1000'and len([m for m in x['Mounts']if m['Type']=='bind'])==1 and all((m['Type']=='bind'and m['Destination']=='/evidence'and m['Source']==str(E)and m['RW'])or(m['Type']=='tmpfs'and m['Destination']=='/tmp')for m in x['Mounts'])and not h.get('PortBindings');assert h['Tmpfs']=={'/tmp':'rw,nosuid,nodev,size=1073741824,mode=1777'};report['runtimeInspect']=x;save();run=call(['docker','start','--attach',cid],'qualification');state=json.loads(subprocess.check_output(['docker','inspect',cid]))[0];report['terminal']=state['State'];save()
 if state['State']['Running']:
  subprocess.run(['docker','stop','--time','5',cid],check=True,timeout=10);state=json.loads(subprocess.check_output(['docker','inspect',cid],timeout=5))[0];assert not state['State']['Running'];report['forcedStop']=True
 report['terminal']=state['State'];save()
 inner=json.loads((E/'qualification.json').read_text());report['status']='MEASURED_COMPILER_OUTPUTS_CAPTURED_PENDING_REVIEW'if run['exit']==0 and not run['guardStop']and not state['State']['OOMKilled']and not report.get('forcedStop')and inner['status']in['MEASURED_COMPILER_OUTPUTS_REVIEW_REQUIRED','CLEAN_STRICT_LANES_CAPTURED_PENDING_REVIEW']else'COMPILER_MEASUREMENT_FAILED'
except BaseException as e:report['status']='COMPILER_MEASUREMENT_FAILED';report['failure']={'name':type(e).__name__,'message':str(e)}
finally:
 deadline=min(time.monotonic()+40,start+940)
 # Independent export reserve; direct runner bind persists after stop and on failure.
 try:
  for candidate in subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=5).decode().split():
   z=json.loads(subprocess.check_output(['docker','inspect',candidate],timeout=5))[0];assert z['Name']=='/ved-lane-a-'+nonce and z['Config']['Labels'].get('instinct.ved-lane-a')==nonce and z['Config']['Image']==tag
   if z['State']['Running']:subprocess.run(['docker','stop','--time','5',candidate],check=True,timeout=10)
   z=json.loads(subprocess.check_output(['docker','inspect',candidate],timeout=5))[0];assert not z['State']['Running'];report['exportTerminal']=z['State']
  assert evidence_bytes()<=512*1024**2
  report['exports']=[{'source':'owned runner bind /evidence','destination':'qualification','persistsAfterStop':True,'files':sum(f.is_file()for f in E.rglob('*')),'bytes':evidence_bytes()}]
 except BaseException as e:report['exportFailure']={'name':type(e).__name__,'message':str(e)};report['status']='COMPILER_MEASUREMENT_FAILED'
 deadline=min(time.monotonic()+60,start+1000)
 # Include possible landed create whose stdout was lost. Exact nonce+image+name only.
 try:
  for cid in subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=10).decode().split():
   x=json.loads(subprocess.check_output(['docker','inspect',cid],timeout=10))[0];assert x['Config']['Labels'].get('instinct.ved-lane-a')==nonce and x['Config']['Image']==tag and x['Name']=='/ved-lane-a-'+nonce
   if x['State']['Running']:subprocess.run(['docker','stop','--time','10',cid],check=True,timeout=15)
   subprocess.run(['docker','rm','--volumes',cid],check=True,timeout=10);report['cleanup'].append({'container':cid,'removed':True})
  x=subprocess.run(['docker','image','rm',tag],capture_output=True,text=True,timeout=15);report['imageCleanup']={'exit':x.returncode,'stdout':x.stdout,'stderr':x.stderr};assert x.returncode==0
  absent=subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=10).decode();assert not absent.strip();report['finalExactNonceContainerAbsence']=True
 except BaseException as e:report['cleanupFailure']={'name':type(e).__name__,'message':str(e)};report['status']='COMPILER_MEASUREMENT_FAILED'
 pins=[]
 for f in sorted(O.rglob('*')):
  if f.is_file()and not f.is_symlink()and f.name not in['receipt.json','evidence-pins.json']:
   b=f.read_bytes();pins.append({'path':str(f.relative_to(O)),'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest()})
 (O/'evidence-pins.json').write_text(json.dumps(pins,indent=2));report['wallSeconds']=time.monotonic()-start;save()
raise SystemExit(0 if report['status']=='MEASURED_COMPILER_OUTPUTS_CAPTURED_PENDING_REVIEW'else 1)
