# Local retained-manifest and bounded synthetic row tests only.
import pathlib,sys,runpy,json,zipfile,copy,ast,subprocess,hashlib
P=pathlib.Path(__file__).resolve().parent;B=pathlib.Path(sys.argv[1]if len(sys.argv)>1 else '/downloads/ved-packaging-v8-order-proposal');Z=pathlib.Path(sys.argv[2]if len(sys.argv)>2 else '/dev/shm/ved-package-v8-terminal.zip');z=zipfile.ZipFile(Z);m=json.loads(z.read('container-output/host-paused-stage-diagnostic.json'))['measured'];rows=m['rows'];f=runpy.run_path(str(P/'stage-directory-policy.py'))['require_stage_directories'];optional='apps/web/node_modules/.vite-temp';links={r['path']for r in rows if r['kind']=='link'};regular={r['path']for r in rows if r['kind']=='regular'};expected={str(parent)for rel in regular|links for parent in pathlib.PurePosixPath(rel).parents if str(parent)!='.'}|{'node_modules/.tmp','apps/web/node_modules/.tmp','packages/opencut-core/node_modules/.tmp'};checks=[]
def ck(name,value):assert value,name;checks.append(name)
def reject(name,rows,want=expected):
 try:f(rows,want)
 except (AssertionError,KeyError):ck(name,True);return
 raise AssertionError(name)
prior=json.dumps(rows);ck('actual-exact-empty-vite-dir',f(rows,expected)['present']);ck('rows-not-mutated',json.dumps(rows)==prior);ck('complete-vector-unchanged',hashlib.sha256(json.dumps(rows,sort_keys=True,separators=(',',':')).encode()).hexdigest()==m['vectorSHA256']);ck('optional-absent-valid',f([r for r in rows if r['path']!=optional],expected)['present']is False)
target=next(r for r in rows if r['path']==optional);ck('actual-identity-type',target['kind']=='directory'and target['uid']==target['gid']==1000 and target['mode']==0o755)
for kind in ['regular','link','directory']:
 bad=copy.deepcopy(rows);bad.append(dict(target,path=optional+'/unexpected',kind=kind));reject('nonempty-'+kind,bad)
for kind in ['regular','link']:
 bad=copy.deepcopy(rows);next(r for r in bad if r['path']==optional)['kind']=kind;reject('wrong-type-'+kind,bad)
for field,value in [('uid',1001),('gid',1001),('mode',0o700)]:
 bad=copy.deepcopy(rows);next(r for r in bad if r['path']==optional)[field]=value;reject('wrong-'+field,bad)
for path in ['apps/web/node_modules/.vite-temp-other','apps/web/node_modules/.other','elsewhere/.vite-temp']:
 reject('other-extra-'+path,rows+[dict(target,path=path)])
missing=next(iter(expected));reject('expected-missing',[r for r in rows if r['path']!=missing]);reject('duplicate-optional',rows+[target]);reject('duplicate-regular',rows+[next(r for r in rows if r['kind']=='regular')])
# Existing whole-stage lstat policy still rejects foreign-device/mode/UID/symlink aliases before directory policy.
s=(P/'host-terminal-source.py').read_text();ck('production-invokes-on-full-rows',"['require_stage_directories'](measured['rows'],expected_dirs)"in s);ck('regular-set-check-unchanged','assert set(regular)==expected'in s)
for name in ['durable-stage.py','outer-packaging.py','stage-cleanup-host.py','stage-cleanup-helper.cjs','stage-watchdog.py','limits.json','workflow.yml','core-reference-order.py','dual-core-identity.cjs','normal-v4-reference.json','strict-v9-reference.json','finite-six-union-permutations.json','custody-gate.py']:
 ck('unchanged-'+name,(P/name).read_bytes()==(B/name).read_bytes())
evidence=json.loads((P/'vite-temp-creator-evidence.json').read_text());source=(P/'creator-source/vite-config.js.txt').read_bytes();actualpin=next(a for a in json.loads(z.read('container-output/inventory.json'))['allInstalledFiles']if a['path']==evidence['sourcePath']);ck('creator-full-bytes-match-actual-installed-pin',len(source)==actualpin['bytes']and hashlib.sha256(source).hexdigest()==actualpin['sha256']);ck('creator-evidence-pin-equal',evidence['sourcePin']==actualpin)
for p in P.glob('*.py'):ast.parse(p.read_text())
for p in P.glob('*.cjs'):subprocess.run(['node','--check',str(p)],check=True,capture_output=True)
ck('AST-CJS-parse',True)
(P/'vite-temp-regression.json').write_text(json.dumps({'scope':'LOCAL_ACTUAL_V8_MEASURED_MANIFEST_ONLY_NO_BUILD','checksPassed':len(checks),'checks':checks},indent=2));print('PASS',len(checks))
