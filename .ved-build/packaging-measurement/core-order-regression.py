# Local literal/retained data and mocked host-capture regressions only.
import pathlib,json,runpy,copy,hashlib,tempfile,time,types,unittest.mock as mock,os,ast,subprocess,sys,zipfile
P=pathlib.Path(__file__).resolve().parent;B=pathlib.Path(sys.argv[1]if len(sys.argv)>1 else '/downloads/ved-packaging-v7-mount-proposal');f=runpy.run_path(str(P/'core-reference-order.py'))['exact_reference_order'];normal=json.loads((P/'normal-v4-reference.json').read_text());rows=normal['files'];vector=normal['vectorSHA256'];checks=[]
def ck(name,value):assert value,name;checks.append(name)
def reject(name,a,r=rows,v=vector):
 try:f(a,r,v)
 except (AssertionError,ValueError,TypeError):ck(name,True);return
 raise AssertionError(name)
actual=json.loads(zipfile.ZipFile(sys.argv[2]).read('container-output/compiler/normal-core-emitted-manifest.json'))['actualManifest']if len(sys.argv)>2 else copy.deepcopy(rows)
ck('actual-retained1318-exact-reference',actual==rows);lex=sorted(actual,key=lambda a:a['path']);ck('old-global-order-fails',lex!=rows);ck('exact-map-reconstructs-original-order',f(lex,rows,vector)==rows);ck('reverse-order-reconstructs-original-order',f(list(reversed(actual)),rows,vector)==rows);ck('original-vector-unchanged',hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest()==vector)
reject('actual-duplicate',actual+[actual[0]]);reject('reference-duplicate',actual,rows+[rows[0]]);reject('missing',actual[:-1]);reject('extra',actual+[dict(actual[0],path='unexpected')]);b=copy.deepcopy(actual);b[0]['path']='other';reject('renamed',b)
for key,val in [('bytes',actual[0]['bytes']+1),('sha256','0'*64),('extra',True),('bytes',True)]:
 b=copy.deepcopy(actual);b[0][key]=val;reject('row-drift-'+key+'-'+str(type(val).__name__),b)
reject('original-vector-mismatch',actual,rows,'0'*64);before=json.dumps(rows);f(lex,rows,vector);ck('reference-object-not-mutated',json.dumps(rows)==before)
D=runpy.run_path(str(P/'host-capture-diagnostics.py'))
with tempfile.TemporaryDirectory()as tmp:
 t=pathlib.Path(tmp);deadline=time.monotonic()+20;D['retain_json'](t/'valid.json',{'hello':'world'},deadline,64);ck('bounded-valid-json',json.loads((t/'valid.json').read_text())=={'hello':'world'})
 for name,d,limit in [('byte-cap',deadline,2),('expired',time.monotonic()-1,64)]:
  try:D['retain_json'](t/(name+'.json'),{'hello':'world'},d,limit)
  except AssertionError:ck(name,not(t/(name+'.json')).exists())
  else:raise AssertionError(name)
 # Production capture with only measurement mocked. No filesystem product tree is read.
 saved=runpy.run_path;capture=saved(str(P/'host-terminal-source.py'))['capture']
 E=t/'output';E.mkdir();(t/'owner.json').write_text(json.dumps({'durableStage':{'name':'stage','identity':{},'links':{'expected':'target'}}}))
 def fake_measure(*args):return {'rows':[],'vectorSHA256':'literal-test-vector'}
 def routed(path,*args,**kw):
  if pathlib.Path(path).name=='durable-stage.py':return {'measure':fake_measure}
  return saved(path,*args,**kw)
 with mock.patch.object(runpy,'run_path',side_effect=routed):
  try:capture('literal-id',t,E,P,deadline,None,None)
  except AssertionError:pass
  else:raise AssertionError('expected dependency mismatch')
 ck('preliminary-manifest-retained-before-comparison',json.loads((E/'host-paused-stage-diagnostic.json').read_text())['measured']==fake_measure());failure=json.loads((E/'host-capture-failure.json').read_text());ck('actual-failure-stage-retained',failure['stage']=='dependency-links-and-controls');ck('traceback-has-production-frame',any(a['function']=='capture'and a['file'].endswith('host-terminal-source.py')for a in failure['tracebackFrames']));ck('failure-no-acceptance-manifest',not(E/'host-paused-complete-stage.json').exists());ck('progress-not-custody',json.loads((E/'host-capture-progress.json').read_text())['status']=='HOST_CAPTURE_IN_PROGRESS_NOT_CUSTODY')
 def fail_measure(*args):raise ValueError('literal failure')
 fake_measure=fail_measure
 (E/'host-paused-stage-diagnostic.json').unlink()
 with mock.patch.object(runpy,'run_path',side_effect=routed):
  try:capture('literal-id',t,E,P,deadline,None,None)
  except ValueError:pass
  else:raise AssertionError('expected measure failure')
 ck('measure-failure-attributed',json.loads((E/'host-capture-failure.json').read_text())['stage']=='whole-stage-measure');ck('failed-measure-no-fabricated-manifest',not(E/'host-paused-stage-diagnostic.json').exists())
for name in ['durable-stage.py','limits.json','workflow.yml','dual-core-identity.cjs','normal-v4-reference.json','strict-v9-reference.json','finite-six-union-permutations.json','outer-packaging.py','stage-watchdog.py','stage-cleanup-host.py','stage-cleanup-helper.cjs','custody-gate.py']:
 ck('unchanged-'+name,(P/name).read_bytes()==(B/name).read_bytes())
for p in P.glob('*.py'):ast.parse(p.read_text())
for p in P.glob('*.cjs'):subprocess.run(['node','--check',str(p)],check=True,capture_output=True)
ck('all-Python-CJS-parse',True)
(P/'core-order-regression.json').write_text(json.dumps({'scope':'SOURCE_LOCAL_RETAINED_MANIFEST_AND_MOCKED_CAPTURE_NO_BUILD','actualManifestUsed':len(sys.argv)>2,'checksPassed':len(checks),'checks':checks},indent=2));print('PASS',len(checks))
