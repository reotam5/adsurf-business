#!/usr/bin/env python3
"""One disposable Docker-daemon qualification, never a production entrypoint.
Requires exact candidate image and owner-provided synthetic fixture bootstrap.
No live configuration, credentials, mounts, provider access or fallback daemon.
"""
import contextlib,hashlib,json,os,pathlib,subprocess,sys,tempfile,time,uuid,signal
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/release'))
sys.path.insert(0,str(ROOT/'.acceptance'))
from generation_shutdown import ready_group,drain_group,inventory,verify_shutdown,logs
from owned_release_job import execute
from release_transaction import accept_recovery
from cleanup_owned import cleanup as cleanup_owned,LABEL
RELEASE=os.environ['GITHUB_SHA'];IMAGE='adsurf-acceptance-api:'+RELEASE
BASE_ID=None
OUT=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-docker-evidence'
if OUT.is_symlink():raise ValueError('Evidence directory cannot be a symlink')
OUT.mkdir(mode=0o700,exist_ok=True)
if not OUT.is_dir():raise ValueError('Evidence path is not a directory')
PROJECT='adsurf-current';NETWORK='del-isolated-'+RELEASE[:12];DB='del-pg-'+RELEASE[:12]
NAMES=['adsurf-current-api-1','adsurf-current-worker-1',DB,'del-fixture-'+RELEASE[:12]]
NONCE=uuid.uuid4().hex
STATE={'nonce':NONCE,'source':RELEASE}
if (OUT/'owned.json').exists():raise ValueError('Existing ownership state')
(OUT/'owned.json').write_text(json.dumps(STATE)+'\n')
DEADLINE=time.monotonic()+390
rows=[]
def call(args,**kwargs):
 kwargs['timeout']=min(kwargs.get('timeout',120),max(.1,DEADLINE-time.monotonic()))
 try:return subprocess.check_output(args,stderr=subprocess.STDOUT,**kwargs)
 except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as error:
  # Diagnostic only: source contains synthetic DB identity, never live secrets.
  raw=error.output or b''
  if isinstance(raw,str):raw=raw.encode()
  number=len(list(OUT.glob('subprocess-failure-*.json')))
  (OUT/('subprocess-failure-'+str(number)+'.log')).write_bytes(raw[:262144])
  (OUT/('subprocess-failure-'+str(number)+'.json')).write_text(json.dumps({'argv':args,'type':type(error).__name__,'returncode':getattr(error,'returncode',None),'bytes':len(raw),'truncated':len(raw)>262144})+'\n')
  raise
def record(name,value):
 rows.append({'test':name,'result':value});(OUT/'results.json').write_text(json.dumps(rows,indent=2)+'\n')
def inspect(ref):return json.loads(call(['docker','inspect',ref],text=True))[0]
def sql(text):return call(['docker','exec','-i',DB,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','adsurf_current'],input=text.encode())
def await_database():
 deadline=min(DEADLINE,time.monotonic()+45)
 while time.monotonic()<deadline:
  try:
   # Official postgres entrypoint temp init server is Unix-socket-only. TCP
   # plus exact DB query cannot succeed on it before POSTGRES_DB is created.
   result=call(['docker','exec',DB,'psql','-h','127.0.0.1','-v','ON_ERROR_STOP=1','-U','postgres','-d','adsurf_current','-Atqc','SELECT current_database()'],text=True,timeout=min(5,max(.1,deadline-time.monotonic())))
   if result.strip()=='adsurf_current':return
  except (subprocess.CalledProcessError,subprocess.TimeoutExpired):pass
  time.sleep(.2)
 raise RuntimeError('Final TCP exact-database readiness deadline')
def await_ready(image):
 while time.monotonic()<min(DEADLINE,READY_DEADLINE):
  try:
   for role in ('api','worker'):
    if not inspect('adsurf-current-'+role+'-1')['State']['Running']:raise RuntimeError('Candidate role exited')
   raw=call(['docker','exec',NAMES[0],'node','--input-type=module','-e',"const r=await fetch('http://127.0.0.1:3000/api/health');if(!r.ok)process.exit(1);console.log(await r.text())"],text=True,timeout=5)
   if json.loads(raw).get('ok')is True:return ready_group(call,{'api':image['Id'],'worker':image['Id']},RELEASE)
  except (subprocess.CalledProcessError,subprocess.TimeoutExpired,ValueError):pass
  time.sleep(.2)
 raise RuntimeError('Shared candidate readiness deadline')
def up(role,env):
 name='adsurf-current-'+role+'-1';entry='worker.js'if role=='worker'else'node-studio-server.js'
 cmd=['docker','run','-d','--name',name,'--network',NETWORK,'--memory','1536m','--cpus','1','--label',LABEL+'='+NONCE,'--label','com.docker.compose.project='+PROJECT,'--label','com.docker.compose.service='+role]
 for k,v in env.items():cmd+=['-e',k+'='+v]
 cmd+=[BASE_ID,'node','dist/'+entry];return call(cmd,text=True).strip()
def cleanup():
 (OUT/'cleanup.json').write_text(json.dumps(cleanup_owned(STATE),indent=2)+'\n')
def interrupted(signum,frame):raise SystemExit('CI runtime interrupted')
signal.signal(signal.SIGTERM,interrupted)
signal.signal(signal.SIGINT,interrupted)
def main():
 global READY_DEADLINE,BASE_ID
 if not (len(RELEASE)==40 and all(c in '0123456789abcdef'for c in RELEASE)):raise ValueError('Invalid source release')
 image=inspect(IMAGE)
 if image['Architecture']!='amd64'or image['Config'].get('Labels',{}).get('org.opencontainers.image.revision')!=RELEASE:raise ValueError('Wrong candidate image')
 BASE_ID=image['Id'];STATE['candidateImageId']=BASE_ID;(OUT/'owned.json').write_text(json.dumps(STATE)+'\n')
 for name in NAMES:
  if call(['docker','ps','-a','--quiet','--filter','name=^/'+name+'$'],text=True).strip():raise ValueError('Resource collision')
 call(['docker','network','create','--label',LABEL+'='+NONCE,'--internal',NETWORK])
 try:
  call(['docker','run','-d','--name',DB,'--label',LABEL+'='+NONCE,'--mount','type=tmpfs,destination=/var/lib/postgresql/data,tmpfs-size=536870912','--network',NETWORK,'--memory','768m','--cpus','1','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=adsurf_current','postgres:14-alpine'])
  await_database()
  fixture=ROOT/'.acceptance/fixture/qualified-schema-only.sql';sql(fixture.read_text())
  env={'DATABASE_URL':'postgres://postgres@'+DB+':5432/adsurf_current','NODE_ENV':'development','STUDIO_BACKGROUND_ENABLED':'0','STUDIO_BILLING_EFFECTS_ENABLED':'false','STUDIO_RELEASE_ID':RELEASE,'TZ':'UTC','API_URL':'http://127.0.0.1:3000','API_PORT':'3000','PORT':'3000'}
  for role in ['api','worker']:up(role,env)
  READY_DEADLINE=time.monotonic()+45;ready=await_ready(image);record('exact built candidate actual API health + worker startup',ready)
  proof=drain_group(call,OUT/'generation-one',{'api':image['Id'],'worker':image['Id']});record('actual Docker PID1 SIGTERM generation-bound drain both roles',proof)
  for role,g in proof['generations'].items():
   (OUT/(role+'-post-stop-inspect.json')).write_text(json.dumps(inspect(g['containerId']),indent=2)+'\n')
   raw=logs(call,g);(OUT/(role+'-generation.log')).write_text(raw)
   stale='\n'.join('2000-01-01T00:00:00Z '+line.split(' ',1)[1]for line in raw.splitlines()if ' 'in line)
   for label,modified in [('missing',raw.splitlines()[0]),('stale',stale)]:
    try:verify_shutdown(g,inventory(call,role,g['containerId']),modified)
    except ValueError:record(role+' '+label+' receipt negative','refused')
    else:raise AssertionError('Invalid receipt accepted')
   wrong=dict(g,containerId='f'*64)
   try:verify_shutdown(wrong,inventory(call,role,g['containerId']),raw)
   except ValueError:record(role+' wrong-generation negative','refused')
   else:raise AssertionError('Wrong generation accepted')
  # Disposable test image only adds test fixtures; candidate product bytes are
  # unchanged and each compared to the qualified base image before execution.
  fixtureImage='adsurf-acceptance-fixture:'+RELEASE
  if call(['docker','image','ls','-q',fixtureImage],text=True).strip():raise ValueError('Fixture image collision')
  fixtureDir=ROOT/'.acceptance/fixture'
  fixtureBase='adsurf-acceptance-base:'+NONCE
  if call(['docker','image','ls','-q',fixtureBase],text=True).strip():raise ValueError('Fixture base tag collision')
  call(['docker','tag',BASE_ID,fixtureBase])
  STATE['baseTag']=fixtureBase;(OUT/'owned.json').write_text(json.dumps(STATE)+'\n')
  if inspect(fixtureBase)['Id']!=BASE_ID:raise ValueError('Fixture base tag mismatch')
  call(['docker','build','--network','none','--pull=false','--label',LABEL+'='+NONCE,'--build-arg','CANDIDATE='+fixtureBase,'-f',str(ROOT/'.acceptance/Fixture.Dockerfile'),'-t',fixtureImage,str(ROOT/'.acceptance')],timeout=60)
  if inspect(fixtureBase)['Id']!=BASE_ID:raise ValueError('Fixture base tag changed during build')
  fixtureInspect=inspect(fixtureImage);fixtureId=fixtureInspect['Id']
  baseLayers=image['RootFS']['Layers']
  if fixtureInspect['RootFS']['Layers'][:len(baseLayers)]!=baseLayers:raise ValueError('Fixture ancestry layer mismatch')
  STATE['fixtureImageId']=fixtureId;(OUT/'owned.json').write_text(json.dumps(STATE)+'\n')
  for name in ['dist/recovery-only.js','dist/node-studio/execution.js','dist/node-billing/webhook.js','dist/recovery-context.js']:
   original=call(['docker','run','--rm','--label',LABEL+'='+NONCE,'--network','none','--entrypoint','sha256sum',BASE_ID,name],text=True)
   copied=call(['docker','run','--rm','--label',LABEL+'='+NONCE,'--network','none','--entrypoint','sha256sum',fixtureId,name],text=True)
   if original!=copied:raise ValueError('Fixture image changed product executable bytes')

  recoveryEnv={**env,'ENV_FILE':'/dev/null','STUDIO_RECOVERY_ONLY':'1','DEL_SYNTHETIC_BOOTSTRAP':'1','STUDIO_MCP_CLONE':'1','STUDIO_STRIPE_MOCK_LOCAL':'1','CANDIDATE_API_ROOT':'/app/apps/api','DEL_MOCK_FIXTURE_FILE':'/tmp/del-recovery-fixture.json','DEL_PROVIDER_RECEIPT_FILE':'/tmp/del-provider-receipt.json','STUDIO_MCP_CLONE_CIMD_CLIENT_ID':'https://del-fixture.invalid/client.json','STUDIO_MCP_CLONE_CIMD_REDIRECT_URI':'https://del-fixture.invalid/callback'}
  # One fixture carrier seeds, direct-entry runs twice in separate processes,
  # then queries durable settlement. No exported recovery dependency injection.
  command=['docker','run','--name','del-fixture-'+RELEASE[:12],'--label',LABEL+'='+NONCE,'--network',NETWORK,'--memory','768m','--cpus','1']
  for k,v in recoveryEnv.items():command+=['-e',k+'='+v]
  command += [fixtureId,'node','/fixture/direct-entry-qualification.mjs']
  result=call(command,text=True,timeout=180)
  if inspect('del-fixture-'+RELEASE[:12])['Image']!=fixtureId:raise ValueError('Fixture carrier image mismatch')
  record('actual direct-entry eligible recovery twice with mock provider deny',json.loads(result.splitlines()[-1]))
  for role in ['api','worker']:call(['docker','rm',proof['generations'][role]['containerId']])
  for role in ['api','worker']:up(role,env)
  READY_DEADLINE=time.monotonic()+45;second=await_ready(image)
  if any(second[r]['generation']['containerId']==proof['generations'][r]['containerId']for r in second):raise ValueError('Generation did not change')
  record('candidate restart uses distinct container and boot generations',second)
  record('rollback candidate actual drain before restore',drain_group(call,OUT/'generation-two',{'api':image['Id'],'worker':image['Id']}))
  record('scope',{'source':RELEASE,'image':image['Id'],'actualDocker':True,'providerNetwork':'internal-only','backgroundExecution':False,'legacyImageAccepted':False,'prodTouched':False})
 finally:cleanup()
if __name__=='__main__':main()
