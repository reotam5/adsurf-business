# Local synthetic controls only. Never imports product or calls Docker/compiler/build.
import pathlib,tempfile,runpy,time,json,stat,ast,types
P=pathlib.Path(__file__).resolve().parent;checks=[]
def ok(name,condition):assert condition,name;checks.append(name)
for f in P.glob('*.py'):ast.parse(f.read_text());ok('AST '+f.name,True)
# POSIX owner/group/other precedence, explicitly covering the denied matching-group case.
def effective(mode,owner,gid,uid,groups):return(mode>>6)&7 if uid==owner else(mode>>3)&7 if gid in groups else mode&7
ok('0757 UID1000 nonmatching group rwx',effective(0o757,1001,1001,1000,[1000])==7)
ok('0757 UID1000 stage-GID member denied write',effective(0o757,1001,1000,1000,[1000])==5)
ok('0700 private ancestor blocks UID1000 host path',effective(0o700,1001,1001,1000,[1000])==0)
ok('0733 cannot enumerate workspace',effective(0o733,1001,1001,1000,[1000])==3)
c=runpy.run_path(str(P/'durable-stage.py'));original_disk=c['live_bounds'].__globals__['shutil'];c['live_bounds'].__globals__['shutil']=types.SimpleNamespace(disk_usage=lambda p:types.SimpleNamespace(free=3*1024**3));ok('synthetic reserve only not actual local admission',True)
with tempfile.TemporaryDirectory(prefix='ved-control-only-')as t:
 root=pathlib.Path(t)/'stage';root.mkdir();ledger=c['ident'](root.lstat());(root/'plain').write_text('x')
 ok('live bounded scan',c['live_bounds'](root,ledger,time.monotonic()+2)['files']==1)
 try:c['measure'](root,ledger,{},time.monotonic()+2)
 except AssertionError:ok('foreign UID synthetic regular rejected',True)
 else:raise AssertionError('foreign UID accepted')
 alias=pathlib.Path(t)/'alias';alias.symlink_to(root,target_is_directory=True)
 try:c['measure'](alias,ledger,{},time.monotonic()+2)
 except OSError:ok('root symlink nofollow rejected',True)
 else:raise AssertionError('root symlink accepted')
 c['LIMITS']['singleBytes']=0
 try:c['live_bounds'](root,ledger,time.monotonic()+2)
 except AssertionError:ok('synthetic oversize cap latches',True)
 else:raise AssertionError('oversize accepted')
outer=(P/'outer-packaging.py').read_text();tail=outer[outer.index('finally:\n    # Repeated'):];ok('failure-finally writer absence before watchdog stop request',tail.index("report['exactNonceContainersAbsent']=True")<tail.index("(O/'stage-watchdog-stop').write_text"));ok('redundant main-loop stage walker removed',"report['lastLiveWholeStage']"not in outer);ok('helper top and work share50000 ceiling',"plan.top.length<=50000"in(P/'stage-cleanup-helper.cjs').read_text());ok('fixture has no large residual tree modes',"mode==='count'"not in(P/'mechanism-tree.cjs').read_text()and"mode==='depth'"not in(P/'mechanism-tree.cjs').read_text())
budget=runpy.run_path(str(P/'mechanism-budget.py'))
try:budget['budget_left'](450,450,600,False,5)
except AssertionError:ok('simulated work exhaustion rejects new work',True)
else:raise AssertionError('expired work admitted')
ok('simulated exhaustion preserves one45s cleanup budget',budget['budget_left'](450,450,600,True,45)==45)
ok('simulated exhaustion rejects new case',not budget['case_admissible'](450,450))
result={'scope':'CONTROL_ONLY_NO_PRODUCT_DOCKER_BUILD_COMPILER_RUNTIME','checks':checks,'uid1000PositiveCrossUIDBehavior':'NOT_EXECUTED_LOCAL_UID1001','helperProcFdMechanism':'SOURCE_AND_PARSE_ONLY_NOT_YET_MEASURED','checksPassed':len(checks)};(P/'control-only-tests.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
