# Source-local mount regression only. No Docker, outer execution or product imports.
import pathlib,runpy,copy,json,ast,tempfile,types,sys,difflib,subprocess
P=pathlib.Path(__file__).resolve().parent;B=pathlib.Path(sys.argv[1]if len(sys.argv)>1 else '/downloads/ved-packaging-v6-proposal');f=runpy.run_path(str(P/'mount-records.py'))['require_exact_mounts'];checks=[]
def ck(name,value):assert value,name;checks.append(name)
a=[{'Type':'bind','Source':'/host/stage','Destination':'/work/compiler-product','Mode':'','RW':True,'Propagation':'rprivate'},{'Type':'bind','Source':'/host/input','Destination':'/case/input','Mode':'','RW':False,'Propagation':'rprivate'}]
ck('exact',f(a,copy.deepcopy(a)));ck('record-order-only',f(a,list(reversed(a))));ck('object-key-order',f(a,[dict(reversed(list(r.items())))for r in a]))
def reject(name,x,y):
 try:f(x,y)
 except (AssertionError,ValueError,TypeError):ck(name,True);return
 raise AssertionError(name)
reject('duplicate-actual',a,a+[a[0]]);reject('duplicate-initial',a+[a[0]],a);reject('duplicate-both',a+[a[0]],a+[a[0]]);reject('missing',a,a[:1]);reject('added',a,a+[dict(a[0],Destination='/unexpected')])
for key,value in {'Type':'volume','Source':'/other','Destination':'/other','Mode':'ro','RW':False,'Propagation':'shared','Extra':True}.items():
 b=copy.deepcopy(a);b[0][key]=value;reject('field-drift-'+key,a,b)
for key in a[0]:
 b=copy.deepcopy(a);del b[0][key];reject('field-removed-'+key,a,b)
b=copy.deepcopy(a);b[0]['RW']=1;reject('bool-not-number',a,b)
b=copy.deepcopy(a);b[0]['Options']={'a':[1,2]};c=copy.deepcopy(b);c[0]['Options']['a'].reverse();reject('nested-order-not-normalized',b,c)
# Extract and execute only the production stage check with fake read-only inspection.
tree=ast.parse((P/'outer-packaging.py').read_text());nodes=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['retain_compiler_inspection','stage_mounts_check']];ck('extract-exact-functions',len(nodes)==2)
base={'Id':'a'*64,'Name':'/fixture-compiler','Image':'image-id','Config':{'Image':'pin','Labels':{'instinct.ved-candidate-compiler':'nonce'},'User':'1000:1000','Env':[],'Entrypoint':['node'],'Cmd':['entry']},'HostConfig':{},'Mounts':copy.deepcopy(a)}
with tempfile.TemporaryDirectory()as temp:
 O=pathlib.Path(temp);fresh=copy.deepcopy(base);fresh['Mounts'][0]['Source']='/wrong';calls=[]
 def read(argv,**kw):
  calls.append(argv);return json.dumps([fresh]).encode()
 env={'O':O,'P':P,'json':json,'os':__import__('os'),'subprocess':types.SimpleNamespace(check_output=read),'time':types.SimpleNamespace(monotonic=lambda:0),'deadline':100,'stage_identity_check':lambda:None,'mount_inspection_sequence':0,'name':'fixture','nonce':'nonce','image':'pin','cs':base,'runpy':runpy}
 exec(compile(ast.fix_missing_locations(ast.Module(body=nodes,type_ignores=[])),'production-functions','exec'),env)
 env['retain_compiler_inspection']('compiler-inspect-initial.json',base)
 try:env['stage_mounts_check']('a'*64)
 except AssertionError:pass
 else:raise AssertionError('expected drift')
 ck('failed-check-retains-complete-initial',json.loads((O/'compiler-inspect-initial.json').read_text())==base);ck('failed-check-retains-complete-fresh',json.loads((O/'compiler-inspect-check-01.json').read_text())==fresh);ck('no-follow-on-alias-query-on-failure',len(calls)==1)
 s=(P/'outer-packaging.py').read_text();ck('initial-retained-before-first-identity-assert',s.index("retain_compiler_inspection('compiler-inspect-initial.json',cs)")<s.index("assert cs['Name']"))
unchanged=['limits.json','workflow.yml','dual-core-identity.cjs','custody-gate.py','stage-watchdog.py','stage-cleanup-host.py','stage-cleanup-helper.cjs','normal-package.cjs','packaging-entry.cjs'];ck('caps-custody-output-unchanged',all((P/n).read_bytes()==(B/n).read_bytes()for n in unchanged))
for p in P.glob('*.py'):ast.parse(p.read_text())
for p in P.glob('*.cjs'):subprocess.run(['node','--check',str(p)],check=True,capture_output=True)
ck('all-AST-CJS-parse',True)
(P/'mount-record-regression.json').write_text(json.dumps({'scope':'LOCAL_SYNTHETIC_DATA_AND_FAKE_INSPECT_ONLY','checksPassed':len(checks),'checks':checks},indent=2));print('PASS',len(checks))
