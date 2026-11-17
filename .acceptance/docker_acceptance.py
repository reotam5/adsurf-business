#!/usr/bin/env python3
"""One disposable Docker-daemon qualification, never a production entrypoint.
Requires exact candidate image and owner-provided synthetic fixture bootstrap.
No live configuration, credentials, mounts, provider access or fallback daemon.
"""
import contextlib,hashlib,json,os,pathlib,subprocess,sys,tempfile,time
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/release'))
from generation_shutdown import ready_group,drain_group,inventory,verify_shutdown,logs
from owned_release_job import execute
from release_transaction import accept_recovery
RELEASE=os.environ['GITHUB_SHA'];IMAGE='adsurf-acceptance-api:'+RELEASE
OUT=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-docker-evidence';OUT.mkdir()
PROJECT='adsurf-current';NETWORK='del-isolated-'+RELEASE[:12];DB='del-pg-'+RELEASE[:12]
NAMES=['adsurf-current-api-1','adsurf-current-worker-1',DB]
rows=[]
def call(args,**kwargs):
 kwargs.setdefault('timeout',120)
 return subprocess.check_output(args,stderr=subprocess.STDOUT,**kwargs)
def record(name,value):
 rows.append({'test':name,'result':value});(OUT/'results.json').write_text(json.dumps(rows,indent=2)+'\n')
def inspect(ref):return json.loads(call(['docker','inspect',ref],text=True))[0]
def sql(text):return call(['docker','exec','-i',DB,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','adsurf_current'],input=text.encode())
def wait_health():
 for _ in range(100):
  if not inspect(NAMES[0])['State']['Running']:raise RuntimeError('Candidate API exited')
  try:
   raw=call(['docker','exec',NAMES[0],'node','--input-type=module','-e',"const r=await fetch('http://127.0.0.1:3000/api/health');if(!r.ok)process.exit(1);console.log(await r.text())"],text=True,timeout=5)
   if json.loads(raw).get('ok')is True:return
  except (subprocess.CalledProcessError,ValueError):pass
  time.sleep(.2)
 raise RuntimeError('Candidate API health deadline')
def up(role,env):
 name='adsurf-current-'+role+'-1';entry='worker.js'if role=='worker'else'node-studio-server.js'
 cmd=['docker','run','-d','--name',name,'--network',NETWORK,'--memory','1536m','--cpus','1','--label','com.docker.compose.project='+PROJECT,'--label','com.docker.compose.service='+role]
 for k,v in env.items():cmd+=['-e',k+'='+v]
 cmd+=[IMAGE,'node','dist/'+entry];return call(cmd,text=True).strip()
def cleanup():
 # Exact named, created-by-this-run resources only. Never broad prune.
 for name in NAMES:
  subprocess.run(['docker','rm','-f',name],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=30)
 subprocess.run(['docker','network','rm',NETWORK],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=15)
def main():
 if not (len(RELEASE)==40 and all(c in '0123456789abcdef'for c in RELEASE)):raise ValueError('Invalid source release')
 image=inspect(IMAGE)
 if image['Architecture']!='amd64'or image['Config'].get('Labels',{}).get('org.opencontainers.image.revision')!=RELEASE:raise ValueError('Wrong candidate image')
 for name in NAMES:
  if call(['docker','ps','-a','--quiet','--filter','name=^/'+name+'$'],text=True).strip():raise ValueError('Resource collision')
 call(['docker','network','create','--internal',NETWORK])
 try:
  call(['docker','run','-d','--name',DB,'--network',NETWORK,'--memory','768m','--cpus','1','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=adsurf_current','postgres:14-alpine'])
  for _ in range(100):
   try:call(['docker','exec',DB,'pg_isready','-U','postgres'],timeout=5);break
   except subprocess.CalledProcessError:time.sleep(.2)
  else:raise RuntimeError('Disposable PostgreSQL not ready')
  fixture=ROOT/'.acceptance/fixture/qualified-schema-only.sql';sql(fixture.read_text())
  env={'DATABASE_URL':'postgres://postgres@'+DB+':5432/adsurf_current','NODE_ENV':'development','STUDIO_BACKGROUND_ENABLED':'0','STUDIO_BILLING_EFFECTS_ENABLED':'false','STUDIO_RELEASE_ID':RELEASE,'TZ':'UTC','API_URL':'http://127.0.0.1:3000','API_PORT':'3000','PORT':'3000'}
  for role in ['api','worker']:up(role,env)
  wait_health();ready=ready_group(call,{'api':image['Id'],'worker':image['Id']},RELEASE);record('exact built candidate actual API health + worker startup',ready)
  proof=drain_group(call,OUT/'generation-one',{'api':image['Id'],'worker':image['Id']});record('actual Docker PID1 SIGTERM generation-bound drain both roles',proof)
  for role,g in proof['generations'].items():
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
  fixtureDir=ROOT/'.acceptance/fixture'
  call(['docker','build','--network','none','--build-arg','CANDIDATE='+IMAGE,'-f',str(ROOT/'.acceptance/Fixture.Dockerfile'),'-t',fixtureImage,str(ROOT/'.acceptance')],timeout=60)
  for name in ['dist/recovery-only.js','dist/node-studio/execution.js','dist/node-billing/webhook.js','dist/recovery-context.js']:
   original=call(['docker','run','--rm','--network','none','--entrypoint','sha256sum',IMAGE,name],text=True)
   copied=call(['docker','run','--rm','--network','none','--entrypoint','sha256sum',fixtureImage,name],text=True)
   if original!=copied:raise ValueError('Fixture image changed product executable bytes')
  fixtureId=inspect(fixtureImage)['Id']
  recoveryEnv={**env,'ENV_FILE':'/dev/null','STUDIO_RECOVERY_ONLY':'1','DEL_SYNTHETIC_BOOTSTRAP':'1','STUDIO_MCP_CLONE':'1','STUDIO_STRIPE_MOCK_LOCAL':'1','CANDIDATE_API_ROOT':'/app/apps/api','DEL_MOCK_FIXTURE_FILE':'/tmp/del-recovery-fixture.json','DEL_PROVIDER_RECEIPT_FILE':'/tmp/del-provider-receipt.json'}
  # One fixture carrier seeds, direct-entry runs twice in separate processes,
  # then queries durable settlement. No exported recovery dependency injection.
  command=['docker','run','--name','del-fixture-'+RELEASE[:12],'--network',NETWORK,'--memory','768m','--cpus','1']
  for k,v in recoveryEnv.items():command+=['-e',k+'='+v]
  command += [fixtureImage,'node','/fixture/direct-entry-qualification.mjs']
  NAMES.append('del-fixture-'+RELEASE[:12])
  result=call(command,text=True,timeout=180)
  record('actual direct-entry eligible recovery twice with mock provider deny',json.loads(result.splitlines()[-1]))
  for role in ['api','worker']:call(['docker','rm','adsurf-current-'+role+'-1'])
  for role in ['api','worker']:up(role,env)
  wait_health();second=ready_group(call,{'api':image['Id'],'worker':image['Id']},RELEASE)
  if any(second[r]['generation']['containerId']==proof['generations'][r]['containerId']for r in second):raise ValueError('Generation did not change')
  record('candidate restart uses distinct container and boot generations',second)
  record('rollback candidate actual drain before restore',drain_group(call,OUT/'generation-two',{'api':image['Id'],'worker':image['Id']}))
  call(['docker','rm','del-fixture-'+RELEASE[:12]])
  call(['docker','image','rm',fixtureImage])
  record('scope',{'source':RELEASE,'image':image['Id'],'actualDocker':True,'providerNetwork':'internal-only','backgroundExecution':False,'legacyImageAccepted':False,'prodTouched':False})
 finally:cleanup()
if __name__=='__main__':main()
