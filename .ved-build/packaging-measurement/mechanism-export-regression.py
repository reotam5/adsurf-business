# Local lightweight regression only. No Docker, product, compiler, npm, provider or DB.
import pathlib,runpy,tempfile,json,ast,subprocess,os,hashlib
P=pathlib.Path(__file__).resolve().parent;checks=[]
script=ast.parse((P/'mechanism-fixture.py').read_text());deadline_policy=runpy.run_path(str(P/'mechanism-budget.py'));export=runpy.run_path(str(P/'mechanism-transport.py'))['export_transport']
def ok(label,value):assert value,label;checks.append(label)
# Execute exact policy-case preparation assignment nodes from launcher, not a retyped approximation.
case=next(n for n in ast.walk(script)if isinstance(n,ast.If)and isinstance(n.test,ast.Compare)and ast.unparse(n.test)=="mode == 'policy'")
namespace={'P':P,'deadline_policy':deadline_policy}
exec(compile(ast.Module(body=case.body,type_ignores=[]),'<exact-policy-extraction>','exec'),namespace)
ok('policy extraction preserves shared deadline policy object',namespace['deadline_policy']is deadline_policy)
assignments=[n for n in ast.walk(script)if isinstance(n,ast.Name)and isinstance(n.ctx,ast.Store)and n.id=='deadline_policy'];ok('deadline policy has exactly one binding',len(assignments)==1)
x=subprocess.run(['node','-e',namespace['policy']],capture_output=True,text=True,timeout=5);ok('exact extracted production numeric policy completes0',x.returncode==0);policy_result=json.loads(x.stdout);ok('nine small numeric boundary controls',policy_result['checks']==9)
for status in ['SYNTHETIC_SUCCESS_CONTROL','FAILED_NOT_PACKAGING_ADMISSION']:
 with tempfile.TemporaryDirectory(prefix='ved-local-export-regression-')as temporary:
  base=pathlib.Path(temporary);evidence=base/'policy/ved-candidate-compiler-evidence';evidence.mkdir(parents=True)
  (base/'fixture-owner.json').write_text(json.dumps({'status':status,'syntheticLocalOnly':True}));(evidence/'policy.json').write_text(json.dumps(policy_result));outside=base/'outside-stage-not-exported';outside.mkdir();(outside/'excluded').write_text('not evidence');(evidence/'no-follow').symlink_to(outside,target_is_directory=True)
  called=[]
  def remaining(seconds=5):called.append(True);return deadline_policy['budget_left'](450,450,600,True,seconds)
  result=export(base,[{'mode':'policy'}],remaining,owner_uid=os.getuid());pins=json.loads((base/'transport/TRANSPORT-PINS.json').read_text());ok(status+' transport exact two regulars',result['files']==2 and len(pins)==2);ok(status+' budget callback still works after extraction',len(called)>=6)
  for row in pins:
   data=(base/'transport'/row['path']).read_bytes();assert len(data)==row['bytes']and hashlib.sha256(data).hexdigest()==row['sha256']
  ok(status+' failed/success ledger value preserved',json.loads((base/'transport/fixture-owner.json').read_text())['status']==status)
with tempfile.TemporaryDirectory(prefix='ved-local-export-deadline-')as temporary:
 base=pathlib.Path(temporary);(base/'fixture-owner.json').write_text('{}')
 def expired(seconds=5):return deadline_policy['budget_left'](600,450,600,True,seconds)
 try:export(base,[],expired,owner_uid=os.getuid())
 except AssertionError:ok('export deadline failure is explicit no completed manifest',not(base/'transport/TRANSPORT-PINS.json').exists())
 else:raise AssertionError('expired export accepted')
result={'scope':'LOCAL_SYNTHETIC_POLICY_THROUGH_PRODUCTION_EXPORT_NO_REMOTE_MECHANISM','checks':checks,'checksPassed':len(checks),'remoteMechanisms':'UNVERIFIED','cleanup':'REMOTE_UNVERIFIED'};(P/'mechanism-export-regression.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
