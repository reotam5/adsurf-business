import pathlib,os,json,subprocess,time,uuid,signal,sys
from cleanup_owned import cleanup,LABEL
ROOT=pathlib.Path(__file__).resolve().parent
OUT=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-pg17-evidence';OUT.mkdir(mode=0o700,exist_ok=False)
NONCE=uuid.uuid4().hex;STATE={'nonce':NONCE};(OUT/'owned.json').write_text(json.dumps(STATE))
DEADLINE=time.monotonic()+300
PG='del-installer-pg-'+NONCE;NETWORK='del-installer-net-'+NONCE;IMAGE='del-installer-test:'+NONCE
counter=0

def call(args,**kw):
 global counter
 kw['timeout']=min(kw.get('timeout',120),max(.1,DEADLINE-time.monotonic()))
 try:return subprocess.check_output(args,stderr=subprocess.STDOUT,**kw)
 except(subprocess.CalledProcessError,subprocess.TimeoutExpired)as e:
  raw=e.output or b''
  if isinstance(raw,str):raw=raw.encode()
  (OUT/('failure-'+str(counter)+'.log')).write_bytes(raw[:262144]);counter+=1;raise

def stop(signum,frame):raise SystemExit('interrupted')
signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
try:
 call(['docker','network','create','--internal','--label',LABEL+'='+NONCE,NETWORK])
 call(['docker','run','-d','--name',PG,'--label',LABEL+'='+NONCE,'--network',NETWORK,'--memory','768m','--cpus','1','--mount','type=tmpfs,destination=/var/lib/postgresql/data,tmpfs-size=536870912','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=adsurf_current','postgres:17'])
 ready=False;until=min(DEADLINE,time.monotonic()+45)
 while time.monotonic()<until:
  try:
   if call(['docker','exec',PG,'psql','-h','127.0.0.1','-U','postgres','-d','adsurf_current','-Atqc','SELECT current_database()'],text=True,timeout=5).strip()=='adsurf_current':ready=True;break
  except(subprocess.CalledProcessError,subprocess.TimeoutExpired):pass
  time.sleep(.2)
 if not ready:raise RuntimeError('exact final TCP readiness failed')
 for name in ['qualified-schema-only.sql','predecessor.sql']:
  raw=(ROOT/name).read_bytes()
  if name=='predecessor.sql':raw=b"SET app.del_synthetic_fixture='1';\n"+raw
  value=call(['docker','exec','-i',PG,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','adsurf_current'],input=raw)
  (OUT/(name+'.log')).write_bytes(value)
 call(['docker','build','--label',LABEL+'='+NONCE,'-t',IMAGE,str(ROOT)],timeout=150)
 image=json.loads(call(['docker','inspect',IMAGE],text=True))[0];pg=json.loads(call(['docker','inspect',PG],text=True))[0]
 STATE['fixtureImageId']=image['Id'];(OUT/'owned.json').write_text(json.dumps(STATE))
 (OUT/'images.json').write_text(json.dumps({'installer':image['Id'],'postgres':pg['Image']},indent=2))
 result=call(['docker','run','--name','del-installer-carrier-'+NONCE,'--label',LABEL+'='+NONCE,'--network',NETWORK,'--memory','512m','--cpus','1','-e','DEL_SYNTHETIC_BOOTSTRAP=1','-e','TZ=UTC','-e','DATABASE_URL=postgres://postgres@'+PG+':5432/adsurf_current',image['Id']],text=True,timeout=240)
 (OUT/'installer-results.json').write_text(result)
 parsed=json.loads(result.splitlines()[-1]);assert parsed['success']is True
 r=json.loads(call(['docker','inspect','del-installer-carrier-'+NONCE],text=True))[0]
 assert r['Image']==image['Id']and r['State']['Status']=='exited'and r['State']['ExitCode']==0 and not r['State']['OOMKilled']
 (OUT/'carrier-terminal.json').write_text(json.dumps({k:r[k]for k in ['Id','Image','State']},indent=2))
finally:
 (OUT/'cleanup.json').write_text(json.dumps(cleanup(STATE),indent=2))
