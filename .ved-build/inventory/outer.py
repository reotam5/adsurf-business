#!/usr/bin/env python3
"""REVIEW ONLY. One bounded compiler/bundle control. Never deployment."""
import pathlib,subprocess,json,hashlib,os,time,signal,shutil,secrets
R=pathlib.Path.cwd();Q=R/'.ved-build/inventory';O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-inventory-evidence';O.mkdir();start=time.monotonic();deadline=start+1000;nonce=secrets.token_hex(8);tag='ved-inventory:'+nonce;label='instinct.ved-inventory='+nonce;owned=[];report={'status':'RUNNING','notDeployment':True,'stages':[],'cleanup':[],'nonce':nonce,'commit':os.environ['GITHUB_SHA']}
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
def call(argv,name):
 left=deadline-time.monotonic();assert left>0,'1000s inventory deadline';stdout=O/(name+'.stdout');stderr=O/(name+'.stderr');began=time.time();guard=None
 with stdout.open('wb')as out,stderr.open('wb')as err:
  p=subprocess.Popen(argv,stdout=out,stderr=err,start_new_session=True,env=dict(os.environ,DOCKER_BUILDKIT='0'))
  while p.poll()is None:
   if time.monotonic()>deadline or shutil.disk_usage(O).free<2*1024**3 or stdout.stat().st_size+stderr.stat().st_size>16*1024**2:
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
 expected={r['path']for r in rows}|{'.ved-build/'+n for n in['run.py','source-vector.json','CONTROL-SHA256SUMS','Dockerfile.qualified']}|{'.github/workflows/private-ved-asr-build.yml'}|{str(f.relative_to(R))for f in Q.rglob('*')if f.is_file()};tracked=set(subprocess.check_output(['git','ls-files','-z']).decode().rstrip('\0').split('\0'));assert tracked==expected,{'missing':sorted(expected-tracked),'extra':sorted(tracked-expected)}
 report['productFilesVerified']=len(rows);report['sourceVectorSHA256']=hashlib.sha256((Q/'product-vector.json').read_bytes()).hexdigest();save()
 # Controls manifest is verified by the workflow before this process. Product Dockerfile remains untouched.
 build=call(['docker','build','--force-rm','--platform','linux/amd64','--file',str(Q/'Dockerfile.qualification'),'--target','inventory-input','--memory','4g','--memory-swap','4g','--cpu-period','100000','--cpu-quota','200000','--label',label,'-t',tag,'.'],'input-image');assert build['exit']==0 and not build['guardStop']
 inspect=json.loads(subprocess.check_output(['docker','image','inspect',tag]))[0];assert inspect['Architecture']=='amd64'and inspect['Os']=='linux';report['inputImage']=inspect;save();expiry=int((time.time()+max(0,deadline-time.monotonic()))*1000)
 cid=subprocess.check_output(['docker','create','--name','ved-inventory-'+nonce,'--label',label,'--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','256','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges=true','--env','NODE_OPTIONS=--max-old-space-size=3072','--env','QUAL_DEADLINE_UNIX_MS='+str(expiry),tag]).decode().strip();owned.append(cid);x=json.loads(subprocess.check_output(['docker','inspect',cid]))[0];assert x['Image']==inspect['Id']and x['Config']['Labels'].get('instinct.ved-inventory')==nonce;report['runtimeInspect']=x;save();run=call(['docker','start','--attach',cid],'inventory');state=json.loads(subprocess.check_output(['docker','inspect',cid]))[0];report['terminal']=state['State'];save()
 for src,dest in[('/evidence','inventory')]:
  export=call(['docker','cp',cid+':'+src,str(O/dest)],'export-'+dest);report.setdefault('exports',[]).append({'source':src,'destination':dest,'exit':export['exit']})
 pins=[]
 for f in sorted(O.rglob('*')):
  if f.is_file()and f.name not in['receipt.json','evidence-pins.json']:
   b=f.read_bytes();pins.append({'path':str(f.relative_to(O)),'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest()})
 (O/'evidence-pins.json').write_text(json.dumps(pins,indent=2));inner=json.loads((O/'inventory/inventory.json').read_text());report['status']='INVENTORY_CAPTURED_NOT_QUALIFIED'if run['exit']==0 and not run['guardStop']and not state['State']['OOMKilled']and inner['status']=='INVENTORY_CAPTURED_NOT_QUALIFIED'and all(e['exit']==0 for e in report['exports'])else'INVENTORY_FAILED'
except BaseException as e:report['status']='INVENTORY_FAILED';report['failure']={'name':type(e).__name__,'message':str(e)}
finally:
 # Include possible landed create whose stdout was lost. Exact nonce+image+name only.
 try:
  for cid in subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=10).decode().split():
   x=json.loads(subprocess.check_output(['docker','inspect',cid],timeout=10))[0];assert x['Config']['Labels'].get('instinct.ved-inventory')==nonce and x['Config']['Image']==tag and x['Name']=='/ved-inventory-'+nonce
   if x['State']['Running']:subprocess.run(['docker','stop','--time','10',cid],check=True,timeout=15)
   subprocess.run(['docker','rm',cid],check=True,timeout=10);report['cleanup'].append({'container':cid,'removed':True})
  x=subprocess.run(['docker','image','rm',tag],capture_output=True,text=True,timeout=15);report['imageCleanup']={'exit':x.returncode,'stdout':x.stdout,'stderr':x.stderr};assert x.returncode==0
  absent=subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=10).decode();assert not absent.strip();report['finalExactNonceContainerAbsence']=True
 except BaseException as e:report['cleanupFailure']={'name':type(e).__name__,'message':str(e)};report['status']='INVENTORY_FAILED'
 report['wallSeconds']=time.monotonic()-start;save()
raise SystemExit(0 if report['status']=='INVENTORY_CAPTURED_NOT_QUALIFIED'else 1)
