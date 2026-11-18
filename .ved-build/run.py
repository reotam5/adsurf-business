import pathlib,subprocess,json,hashlib,os,time,signal,shutil,re
R=pathlib.Path.cwd();O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-asr-build-evidence';O.mkdir();nonce=os.environ['GITHUB_SHA'][:16];tag='ved-asr-build:'+nonce;deadline=time.monotonic()+1000;report={'sha':os.environ['GITHUB_SHA'],'scope':'exact b28 semantic VED integration plus canonical empty seed, session ownership, DEL schema/pin/producer guards and minimal MCP recovery; no-skip core/web/API compile plus ordinary web/headless bundle; no runtime/deploy/provider','stages':[],'notDeployment':True};P=R/'.ved-build'
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
def free():return int(next(x.split()[1]for x in pathlib.Path('/proc/meminfo').read_text().splitlines()if x.startswith('MemAvailable:')))*1024
def call(a,env=None):
 start=time.monotonic();out=O/('stage-'+str(len(report['stages']))+'.log');why=None
 with out.open('wb')as f:
  p=subprocess.Popen(a,stdout=f,stderr=subprocess.STDOUT,start_new_session=True,env=env)
  while p.poll()is None:
   if time.monotonic()>deadline or shutil.disk_usage(O).free<2*1024**3 or out.stat().st_size>16*1024**2:
    why='bounded wall/disk/output guard';os.killpg(p.pid,signal.SIGTERM)
    try:p.wait(timeout=20)
    except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait()
    break
   time.sleep(1)
 report['stages'].append({'argv':a,'exit':p.returncode,'seconds':time.monotonic()-start,'guardStop':why,'log':out.name});save();assert p.returncode==0 and why is None
try:
 report['admission']={'memoryAvailableBytes':free(),'diskFreeBytes':shutil.disk_usage(O).free,'requiredMemoryBytes':5*1024**3,'requiredDiskBytes':12*1024**3};save();assert free()>=5*1024**3 and shutil.disk_usage(O).free>=12*1024**3
 vector=json.loads((P/'source-vector.json').read_text());actual=[]
 for row in vector:
  f=R/row['path'];assert f.is_file()and not f.is_symlink();b=f.read_bytes();assert len(b)==row['bytes']and hashlib.sha256(b).hexdigest()==row['sha256']
 expected={r['path'] for r in vector}|{'.ved-build/'+n for n in ['run.py','source-vector.json','CONTROL-SHA256SUMS','Dockerfile.qualified']}|{'.github/workflows/private-ved-asr-build.yml'}
 tracked=set(subprocess.check_output(['git','ls-files','-z']).decode().rstrip('\0').split('\0'));assert tracked==expected, {'extra':sorted(tracked-expected),'missing':sorted(expected-tracked)};report['exactTrackedFileEquality']=True
 report['verifiedSourceFiles']=len(vector);report['sourceVectorSHA256']=hashlib.sha256((P/'source-vector.json').read_bytes()).hexdigest();save()
 env=dict(os.environ,DOCKER_BUILDKIT='0');call(['docker','build','--platform','linux/amd64','--file','.ved-build/Dockerfile.qualified','--target','studio-build','--memory','4g','--memory-swap','4g','--cpu-period','100000','--cpu-quota','200000','--label','org.opencontainers.image.revision='+os.environ['GITHUB_SHA'],'-t',tag,'.'],env)
 log=(O/report['stages'][-1]['log']).read_text(errors='replace');assert log.count('BIL_FULL_API_TSC_EXIT_0')>=2;heaps=re.findall(r'^BIL_API_HEAP_LIMIT_BYTES=(\d+)$',log,re.M);assert len(heaps)==1 and 3*1024**3<=int(heaps[0])<4*1024**3;report['actualV8HeapLimitBytes']=int(heaps[0]);report['explicitFullAPITscExit0']=True;report['v8HeapMiB']=3072;save()
 x=json.loads(subprocess.check_output(['docker','image','inspect',tag]))[0];assert x['Architecture']=='amd64'and x['Os']=='linux';report['image']={k:x[k]for k in ['Id','Architecture','Os','Size']};report['status']='studio-build-passed';save()
 cid=subprocess.check_output(['docker','create',tag]).decode().strip();report['exportContainer']=cid;save()
 try:
  call(['docker','cp',cid+':/app/apps/web/dist',str(O/'web-dist')])
 finally:
  p=subprocess.run(['docker','rm',cid],capture_output=True,text=True);report['exportContainerCleanupExit']=p.returncode;save()
 rows=[]
 for f in sorted((O/'web-dist').rglob('*')):
  if f.is_file():
   b=f.read_bytes();rows.append({'path':str(f.relative_to(O/'web-dist')),'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest()})
 (O/'dist-pins.json').write_text(json.dumps(rows,indent=2));report['exportedDistFiles']=len(rows);save()
finally:
 p=subprocess.run(['docker','image','rm',tag],capture_output=True,text=True);report['ownImageCleanup']={'exit':p.returncode,'removed':p.returncode==0};save()
