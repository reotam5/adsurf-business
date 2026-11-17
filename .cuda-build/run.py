import pathlib,subprocess,json,hashlib,os,time,shutil,tarfile,signal
R=pathlib.Path.cwd();O=pathlib.Path(os.environ['RUNNER_TEMP'])/'cuda-build-evidence';O.mkdir();NONCE=hashlib.sha256(os.environ['GITHUB_SHA'].encode()).hexdigest()[:16];created=[];deadline=time.monotonic()+1500
report={'sha':os.environ['GITHUB_SHA'],'nonce':NONCE,'platform':'linux/amd64','scope':'two optional native CUDA-extra install skips only','stages':[],'containers':[],'notInference':True,'notDeployment':True}
def save():
 (O/'result.json').write_text(json.dumps(report,indent=2))
def call(a,limit=1200):
 t=time.monotonic();end=min(t+limit,deadline);p=subprocess.Popen(a,start_new_session=True);aborted=None;minimum=shutil.disk_usage(O).free
 while p.poll()is None:
  free=shutil.disk_usage(O).free;minimum=min(minimum,free)
  if free<2*1024**3 or time.monotonic()>end:
   aborted='ephemeral-runner-disk-floor'if free<2*1024**3 else 'bounded-command-deadline';os.killpg(p.pid,signal.SIGTERM)
   try:p.wait(timeout=10)
   except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait(timeout=10)
   break
  time.sleep(1)
 report['stages'].append({'argv':a,'exit':p.returncode,'seconds':time.monotonic()-t,'minimumRunnerFreeBytes':minimum,'aborted':aborted});save();assert aborted is None and p.returncode==0
try:
 disk=shutil.disk_usage(O).free;report['runnerAdmission']={'diskFreeBytes':disk,'initialDiskPolicyBytes':2*1024**3,'diskPolicyIsNotProductMinimum':True};save()
 assert disk>=2*1024**3
 mem=int(next(l.split()[1]for l in pathlib.Path('/proc/meminfo').read_text().splitlines()if l.startswith('MemAvailable:')))*1024;assert mem>=5*1024**3
 report['runnerAdmission']={'availableBytes':mem,'diskFreeBytes':shutil.disk_usage(O).free};save()
 vector=json.loads((R/'.cuda-build/source-vector.json').read_text())
 for row in vector:
  p=R/row['path'];assert p.is_file()and not p.is_symlink();b=p.read_bytes();assert len(b)==row['bytes']and hashlib.sha256(b).hexdigest()==row['sha256']
 report['sourceVectorVerified']=len(vector);save()
 for role in ['api','web']:call(['docker','build','--platform','linux/amd64','--target','studio-'+role,'--label','org.opencontainers.image.revision='+os.environ['GITHUB_SHA'],'-t','cuda-policy-'+role+':'+NONCE,'.'])
 for role in ['api','web']:
  image=json.loads(subprocess.check_output(['docker','image','inspect','cuda-policy-'+role+':'+NONCE]))[0];assert image['Os']=='linux'and image['Architecture']=='amd64';report[role+'Image']={k:image[k]for k in ['Id','Os','Architecture','Size']};save()
 imageid=report['webImage']['Id'];name='cuda-policy-web-'+NONCE;p=subprocess.run(['docker','create','--name',name,'--network','none','--read-only','--memory','128m','--memory-swap','128m','--cpus','.5','--pids-limit','32','--cap-drop','ALL','--security-opt','no-new-privileges=true','--entrypoint','/bin/false',imageid],capture_output=True,text=True,check=True);cid=p.stdout.strip();created.append(cid);report['containers'].append({'id':cid,'name':name,'image':imageid,'neverStarted':True});save();web=O/'web';web.mkdir();call(['docker','cp',cid+':/usr/share/nginx/html/.',str(web)],180)
 rows=[]
 for p in sorted(web.rglob('*')):
  assert not p.is_symlink()
  if p.is_file():b=p.read_bytes();rows.append({'path':str(p.relative_to(web)),'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest()})
 assert sum(r['bytes']for r in rows)<256*1024**2;assert (web/'index.html').stat().st_size>0 and (web/'favicon.png').is_file()
 workers=[]
 for p in web.rglob('*.js'):
  s=p.read_text(errors='replace')
  if 'automatic-speech-recognition'in s and 'transcribe'in s:workers.append(str(p.relative_to(web)))
 assert workers,'emitted browser ASR worker missing';wasm=[r for r in rows if r['path'].endswith('.wasm')];assert wasm,'emitted WASM missing'
 expected=[]
 for sub,base in [('bundled','bundled'),('atlas','')]:
  for p in (R/'packages/opencut-core/src/fonts'/sub).rglob('*'):
   if p.is_file():
    rel=p.relative_to(R/'packages/opencut-core/src/fonts'/sub);dest=web/'fonts'/base/rel;assert dest.is_file()and dest.read_bytes()==p.read_bytes();expected.append(str(dest.relative_to(web)))
 report['browserArtifacts']={'workerFiles':workers,'wasm':wasm,'exactSourceFontFiles':len(expected),'webFiles':len(rows),'webBytes':sum(r['bytes']for r in rows),'manifestSha256':hashlib.sha256(json.dumps(rows,sort_keys=True).encode()).hexdigest(),'browserInferenceNotRun':True};(O/'web-manifest.json').write_text(json.dumps(rows,indent=2));save()
 # Retain emitted worker, WASM, fonts and HTML as evidence, not credentials or models.
 with tarfile.open(O/'browser-assets.tgz','w:gz')as t:
  for row in rows:
   if row['path']in workers or row['path'].endswith('.wasm')or row['path'].startswith('fonts/')or row['path']=='index.html':t.add(web/row['path'],arcname=row['path'],recursive=False)
 shutil.rmtree(web);report['status']='build-and-artifact-checks-passed';save()
finally:
 report['cleanup']=[]
 for cid in created:
  x=json.loads(subprocess.check_output(['docker','inspect',cid]))[0];assert not x['State']['Running']and x['State']['Status']=='created';p=subprocess.run(['docker','rm',cid],capture_output=True,text=True);report['cleanup'].append({'id':cid,'exit':p.returncode});assert p.returncode==0
 save()
