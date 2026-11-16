#!/usr/bin/env python3
"""Root-owned forced command. Install only after review. Never run from upload."""
import contextlib,fcntl,hashlib,json,os,pathlib,re,shutil,subprocess,sys,tarfile,tempfile,time,urllib.request
ROOT=pathlib.Path('/var/lib/adsurf-release-pipeline')
BASE=pathlib.Path('/opt/adsurf-releases/current2655/compose.yml')
COMMAND=re.compile(r'(validate|deploy) ([0-9a-f]{40}) ([0-9a-f]{64})')
LIMIT=2*1024**3
EXPECTED_SCHEMA={'studio_ved_schema_installs':('ved-bootstrap-v24','120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0'),'studio_bil_schema_installs':('residual-route-prep-v5','483e9623d481effb44dcc407cb7e62b37707ffa9afa6653389371efabdf7f1fd')}
def call(args,**kwargs):return subprocess.check_output(args,stderr=subprocess.STDOUT,**kwargs)
def receive(stream,dest,expected):
 h=hashlib.sha256();size=0
 with open(dest,'xb') as out:
  while True:
   chunk=stream.read(1024*1024)
   if not chunk:break
   size+=len(chunk)
   if size>LIMIT:raise ValueError('Bundle exceeds size cap')
   h.update(chunk);out.write(chunk)
 if h.hexdigest()!=expected:raise ValueError('Bundle transport checksum mismatch')
def unpack(archive,dest):
 with tarfile.open(archive,'r:') as tar:
  members=tar.getmembers();names=[x.name for x in members]
  if sorted(names)!=['api.tar.gz','manifest.json','web.tar.gz'] or any(not x.isfile() for x in members):raise ValueError('Unexpected bundle members')
  if sum(x.size for x in members)>LIMIT or any(x.size>LIMIT for x in members):raise ValueError('Expanded bundle exceeds cap')
  for x in members:
   with tar.extractfile(x) as source,open(dest/x.name,'xb') as target:shutil.copyfileobj(source,target)
def schema_check():
 for table,(key,value) in EXPECTED_SCHEMA.items():
  q=f"SELECT sha256 FROM {table} WHERE id='{key}'"
  actual=call(['docker','exec','adsurf-business-db-1','sh','-c','psql -U "$POSTGRES_USER" -d adsurf_current -At -c "$1"','sh',q],text=True).strip()
  if actual!=value:raise ValueError('Required production schema baseline missing')
def atomic_write(path,data):
 path=pathlib.Path(path);temporary=path.with_name(path.name+'.pending')
 with open(temporary,'wb') as out:
  os.chmod(temporary,0o600);out.write(data);out.flush();os.fsync(out.fileno())
 os.replace(temporary,path)
def healthy():
 for _ in range(30):
  try:
   headers={'User-Agent':'AdSurfReleaseHealth/1.0'}
   api_request=urllib.request.Request('https://adsurf.store/api/health',headers=headers)
   web_request=urllib.request.Request('https://adsurf.store/',headers=headers)
   with urllib.request.urlopen(api_request,timeout=5) as r:api=json.load(r)
   with urllib.request.urlopen(web_request,timeout=5) as r:web=r.status==200
   if api.get('ok') is True and web:return True
  except Exception:pass
  time.sleep(2)
 return False
def verify_oidc(token,commit,checksum):
 import jwt
 # Bind a short-lived, signed GitHub identity to this exact archive digest.
 client=jwt.PyJWKClient('https://token.actions.githubusercontent.com/.well-known/jwks')
 key=client.get_signing_key_from_jwt(token)
 claims=jwt.decode(token,key.key,algorithms=['RS256'],audience='adsurf-deploy:'+checksum,issuer='https://token.actions.githubusercontent.com',options={'require':['exp','iat','nbf','sub']})
 expected={'repository':'reotam5/adsurf-business','ref':'refs/heads/main','sha':commit,'event_name':'push','workflow_ref':'reotam5/adsurf-business/.github/workflows/release.yml@refs/heads/main','repository_id':'1426564554','repository_owner_id':'41591313','environment':'production','sub':'repo:reotam5@41591313/adsurf-business@1426564554:environment:production'}
 if any(claims.get(k)!=v for k,v in expected.items()):raise ValueError('Deployment identity is not reviewed main workflow')
 if time.time()-claims['iat']>300:raise ValueError('Deployment identity too old')
 if not re.fullmatch(r'[0-9]+',claims.get('run_id','')) or not re.fullmatch(r'[0-9]+',claims.get('run_attempt','')):raise ValueError('Missing run identity')
 return claims['run_id']+'-'+claims['run_attempt']
# Only images created by this repository's release build are cleanup candidates.
RELEASE_TAG=re.compile(r'adsurf-release-(api|web):([0-9a-f]{40})')
IMAGE_ID=re.compile(r'sha256:[0-9a-f]{64}')
SOURCE='https://github.com/reotam5/adsurf-business'
def docker_ids(kind):
 values=call(['docker',kind,'ls','--all','--quiet','--no-trunc'],text=True).split()
 pattern=IMAGE_ID if kind=='image' else re.compile(r'[0-9a-f]{64}')
 if any(not pattern.fullmatch(x) for x in values):raise ValueError('Invalid Docker inventory')
 return sorted(set(values))
def image_info(ref):
 values=json.loads(call(['docker','image','inspect',ref]))
 if len(values)!=1 or not IMAGE_ID.fullmatch(values[0].get('Id','')):raise ValueError('Invalid image inspection')
 return values[0]
def cleanup_protected():
 # Fail closed when current deployment metadata or any container cannot be read.
 current=json.loads((ROOT/'current.json').read_text())
 if not re.fullmatch(r'[0-9a-f]{40}',current.get('commit','')) or set(current.get('images',{}))!={'api','web'}:raise ValueError('Missing current release identity')
 protected=set()
 for value in current['images'].values():
  image_id=value.get('id','')
  if not IMAGE_ID.fullmatch(image_id):raise ValueError('Invalid current release image')
  protected.add(image_id)
 # Include stopped containers, every service, and the canonical Docker identity.
 for container_id in docker_ids('container'):
  values=json.loads(call(['docker','container','inspect',container_id]))
  if len(values)!=1 or not IMAGE_ID.fullmatch(values[0].get('Image','')):raise ValueError('Invalid container inspection')
  used=values[0]['Image'];protected.add(used);protected.add(image_info(used)['Id'])
 # Also protect compose references even if a service currently has no container.
 import yaml
 config=yaml.safe_load(BASE.read_bytes())
 for service in config['services'].values():
  ref=service.get('image')
  if not isinstance(ref,str) or not ref:raise ValueError('Missing compose image reference')
  protected.add(image_info(ref)['Id'])
 return current['commit'],protected
def old_release_image(image,incoming,current,protected):
 image_id=image.get('Id','');tags=image.get('RepoTags') or []
 # Multiple tags or unknown/dangling ownership are retained, never force-removed.
 if image_id in protected or len(tags)!=1:return False
 match=RELEASE_TAG.fullmatch(tags[0])
 labels=image.get('Config',{}).get('Labels') or {}
 return bool(match and match[2] not in {incoming,current} and
  labels.get('org.opencontainers.image.revision')==match[2] and
  labels.get('org.opencontainers.image.source')==SOURCE)
def cleanup_old_images(commit):
 current,protected=cleanup_protected()
 candidates=[]
 for image_id in docker_ids('image'):
  info=image_info(image_id)
  if info['Id']!=image_id:raise ValueError('Image inventory identity mismatch')
  if old_release_image(info,commit,current,protected):candidates.append(image_id)
 removed=0
 for image_id in candidates:
  # Re-read ownership, current metadata, compose, and ALL container references
  # immediately before each exact-ID removal. Docker's non-force check is final.
  current,protected=cleanup_protected()
  if not old_release_image(image_info(image_id),commit,current,protected):continue
  call(['docker','image','rm','--no-prune',image_id]);removed+=1
 # No volumes, containers, networks, build cache, or parent-image prune is used.
 print('RELEASE_CLEANUP_COMPLETE '+str(removed),flush=True)
def main():
 # No shell, file path or compose argument is accepted from the caller.
 match=COMMAND.fullmatch(os.environ.get('SSH_ORIGINAL_COMMAND',''))
 if not match:raise ValueError('Only fixed validate/deploy command is allowed')
 mode,commit,checksum=match.groups()
 ROOT.mkdir(mode=0o700,exist_ok=True)
 with open(ROOT/'release.lock','a') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  token=sys.stdin.buffer.readline(16384).decode('ascii').strip()
  if mode=='deploy':
   if not (ROOT/'ENABLED').is_file():raise ValueError('Deployment is not enabled')
   run=verify_oidc(token,commit,checksum)
   if not (ROOT/'ENABLED').is_file():raise ValueError('Deployment is not enabled')
   # Atomically consume authenticated run identity BEFORE the first deletion.
   # A cleanup/disk failure requires a new supported workflow run attempt.
   with open(ROOT/('used-'+run),'x') as out:out.write(commit+' '+checksum+'\n')
   cleanup_old_images(commit)
  # Validate and root rehearsal never clean images. Keep the existing disk floor.
  free=shutil.disk_usage(ROOT).free
  print('RELEASE_DISK_FREE '+str(free),flush=True)
  if free<7*1024**3:raise ValueError('Insufficient safe release disk budget')
  with tempfile.TemporaryDirectory(prefix='incoming-',dir=ROOT) as temp:
   stage=pathlib.Path(temp)
   receive(sys.stdin.buffer,stage/'bundle.tar',checksum);unpack(stage/'bundle.tar',stage)
   # Import verifier ONLY from the root-owned installed directory.
   sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent));from manifest import verify
   m=verify(stage)
   if m['commit']!=commit:raise ValueError('Commit identity mismatch')
   schema_check()
   from archive import identity
   runtime_ids={}
   load_images=mode=='deploy' or os.environ.get('ADSURF_ROOT_REHEARSAL')=='1'
   for name,image in m['images'].items():
    tag,allowed,config=identity(stage/image['file'],name,commit,image['id'])
    if not load_images:continue
    call(['docker','load','-i',str(stage/image['file'])])
    actual=json.loads(call(['docker','image','inspect',tag]))[0]
    if actual['Id'] not in allowed or actual.get('RootFS',{}).get('Layers')!=config['rootfs']['diff_ids']:raise ValueError('Loaded image identity mismatch')
    runtime_ids[name]=actual['Id']
    if actual['Architecture']!='amd64' or actual['Config'].get('Labels',{}).get('org.opencontainers.image.revision')!=commit:raise ValueError('Loaded image provenance mismatch')
   if mode=='validate':print('VALIDATED_NO_DEPLOY '+commit);return
   if not (ROOT/'ENABLED').is_file():raise ValueError('Deployment is not enabled')
   import yaml
   original=BASE.read_bytes();config=yaml.safe_load(original)
   previous=yaml.safe_load(original)
   for name in ['api','web']:
    prior=json.loads(call(['docker','inspect','adsurf-current-'+name+'-1']))[0]
    previous['services'][name]['image']=prior['Image']
   rollback=yaml.safe_dump(previous,sort_keys=False).encode()
   for name in ['api','web']:config['services'][name]['image']=runtime_ids[name]
   volumes=config['services']['api'].get('volumes',[])
   known='./release-ved30-save-20261115/video-edit-routes.js:/app/apps/api/dist/node-studio/video-edit-routes.js:ro'
   config['services']['api']['volumes']=[x for x in volumes if x!=known]
   release=ROOT/(str(time.time_ns())+'-'+commit);release.mkdir(mode=0o700)
   (release/'before.yml').write_bytes(rollback);(release/'original.yml').write_bytes(original);(release/'manifest.json').write_text(json.dumps(m,indent=2)+'\n')
   candidate=release/'candidate.yml';atomic_write(candidate,yaml.safe_dump(config,sort_keys=False).encode())
   call(['docker','compose','-p','adsurf-current','--project-directory',str(BASE.parent),'-f',str(candidate),'config','--quiet'])
   atomic_write(BASE,candidate.read_bytes())
   command=['docker','compose','-p','adsurf-current','-f',str(BASE),'up','-d','--no-deps','api','web']
   try:
    call(command)
    for name in ['api','web']:
     actual=json.loads(call(['docker','inspect','adsurf-current-'+name+'-1']))[0]
     if actual['Image']!=runtime_ids[name]:raise ValueError('Served image identity mismatch')
    if not healthy():raise ValueError('Postdeploy health checks failed')
   except Exception:
    atomic_write(BASE,rollback);call(command)
    (release/'result').write_text('ROLLED_BACK\n')
    if not healthy():raise RuntimeError('Rollback health failed; operator required')
    raise RuntimeError('Release failed and previous API/web release restored')
   (release/'result').write_text('DEPLOYED\n');(ROOT/'current.json').write_text(json.dumps(m)+'\n')
   print('DEPLOYED '+commit)
if __name__=='__main__':
 try:main()
 except Exception as error:
  # Never print subprocess output: compose can echo credentials on failure.
  print('RELEASE_FAILED '+type(error).__name__,file=sys.stderr);sys.exit(1)
