from pathlib import Path
import tempfile,runpy,time,json,hashlib,zipfile,io,ast
B=Path(__file__).resolve().parent;q=B/'lock-generation';checks=[]
def ok(n,b):assert b,n;checks.append(n)
for p in q.glob('*.py'):ast.parse(p.read_text());checks.append('AST '+p.name)
with tempfile.TemporaryDirectory()as tmp:
 t=Path(tmp)/'owned';o=Path(tmp)/'evidence';t.mkdir();o.mkdir();g=t/'generated';g.mkdir(mode=0o733);g.chmod(0o733);d=g/'npm-debug';d.mkdir(mode=0o733);d.chmod(0o733);(d/'000.log').write_bytes(b'synthetic debug\n');(g/'npm.stderr').write_bytes(b'synthetic failure\n');(t/'captured').mkdir();(t/'captured/a.json').write_bytes(b'{}');(t/'native-cache/files/empty').mkdir(parents=True);(t/'native-cache/files/a').write_bytes(b'abc')
 preserve=runpy.run_path(str(q/'preserve-evidence.py'))['preserve'];one=preserve(t,o,time.monotonic()+10);two=preserve(t,o,time.monotonic()+10)
 ok('two passes retained',len(two['passes'])==2);ok('first pass rows not lost',all(a in two['rows']for a in one['rows']));ok('directory audits both passes',all(p['sourceDirectoryAudit']for p in two['passes']))
 try:preserve(t,o,time.monotonic()+10)
 except AssertionError:checks.append('third preservation pass denied')
 else:raise AssertionError('third pass permitted')
 pin=runpy.run_path(str(q/'pin-evidence.py'))['pin'];m=pin(o);ok('emptydir observed not transportrequired','retained-native-cache/files/empty'in m['observedEmptyDirectoriesNotTransportRequired']and 'retained-native-cache/files/empty'not in m['impliedParentDirectories']);archive=io.BytesIO()
 with zipfile.ZipFile(archive,'w')as z:
  for p in o.rglob('*'):
   if p.is_file():z.writestr(str(p.relative_to(o)),p.read_bytes())
 with zipfile.ZipFile(archive)as z:
  ok('transport exact regular paths',set(z.namelist())=={a['path']for a in m['rows']}|{'FINAL-EVIDENCE-PINS.json'});ok('transport hashes',all(hashlib.sha256(z.read(a['path'])).hexdigest()==a['sha256']and len(z.read(a['path']))==a['bytes']for a in m['rows']))
  parents={str(v)for n in z.namelist()if n!='FINAL-EVIDENCE-PINS.json'for v in Path(n).parents if str(v)!='.'};ok('transport impliedparents exact',parents==set(m['impliedParentDirectories']))
 # Pure Unix permission arithmetic, not a claim of actual cross-UID execution.
 mode=d.stat().st_mode&0o777;ok('hostowned733 allows uid1000 child creation and host deletion',bool(mode&0o003==0o003)and bool(mode&0o300==0o300))
base=Path('/downloads/ved-inventory-ci-ready/.ved-build/combined-repair-source-v4')
for n in ['materialize-native-cache.cjs','input-pins.json']:ok('no change '+n,(q/n).read_bytes()==(base/'lock-generation'/n).read_bytes())
plan=json.loads((q/'packument-plan.json').read_text());prior=json.loads((base/'lock-generation/packument-plan.json').read_text());ok('exact one finite addition',plan['rows'][:-1]==prior['rows']and len(plan['rows'])==24 and plan['rows'][-1]['name']=='isexe');ok('v6launcherbinding','combined-repair-source-v6'in(q/'workflow-source.yml').read_text()and 'combined-repair-source-v4'not in(q/'workflow-source.yml').read_text());ok('no broad repairs',all(x not in(q/'outer.py').read_text()for x in ['chown','sudo','chmod -R']))
report={'scope':'SOURCE_ONLY_SYNTHETIC_FILES_AND_SYNTAX_NOT_RUNNER_OR_CROSS_UID_EXECUTION','checksPassed':len(checks),'checks':checks,'limits':['no container/npm/metadata capture/CI/push executed','crossUID cleanup remains unexecuted source review, permission arithmetic only','current original historical cleanup remains failed']};(B/'source-static-checks.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2))
