# Source-only narrow admission regression. No outer execution or product imports.
import ast,pathlib,json,hashlib,types,difflib,subprocess,sys
P=pathlib.Path(__file__).resolve().parent
B=pathlib.Path(sys.argv[1]if len(sys.argv)>1 else '/downloads/ved-packaging-durable-v5')
checks=[]
def ck(name,condition):
 assert condition,name
 checks.append(name)
s=(P/'outer-packaging.py').read_text();tree=ast.parse(s)
block=None
for n in ast.walk(tree):
 if isinstance(n,ast.Try):
  for i,node in enumerate(n.body):
   if isinstance(node,ast.Assign)and any(isinstance(t,ast.Name)and t.id=='host_identity'for t in node.targets):block=n.body[i:i+4]
assert block and isinstance(block[1],ast.Assert)
code=compile(ast.fix_missing_locations(ast.Module(body=block,type_ignores=[])),'host-admission-statements','exec')
for name,uid,gid,groups,accepted in [('observed',1001,1001,[4,100,113,999,1001],True),('singleton',1001,1001,[1001],True),('empty-supplemental',1001,1001,[],True),('wrong-uid',1000,1001,[1001],False),('wrong-gid',1001,1000,[1001],False),('root',0,0,[0],False)]:
 env={'os':types.SimpleNamespace(geteuid=lambda:uid,getegid=lambda:gid,getgroups=lambda:list(groups)),'report':{},'owner':{}}
 try:exec(code,env);got=True
 except AssertionError:got=False
 ck(name,got==accepted)
 if accepted:ck(name+'-recorded',env['owner']['hostIdentity']==env['report']['hostIdentity']=={'uid':uid,'gid':gid,'supplementaryGroups':groups})
 else:ck(name+'-no-record-on-rejection',not env['owner']and not env['report'])
new_files={'NEXT-PACKAGING-PROPOSAL.md','host-groups-regression.py','host-groups-regression.json','next-packaging-source.diff'}
base={f.relative_to(B).as_posix():f.read_bytes()for f in B.rglob('*')if f.is_file()}
ck('single-executable-source-change',all((P/r).read_bytes()==b for r,b in base.items()if r not in ['outer-packaging.py','SOURCE-PINS.json']))
ck('limits-byte-identical',(P/'limits.json').read_bytes()==(B/'limits.json').read_bytes())
ck('workflow-byte-identical',(P/'workflow.yml').read_bytes()==(B/'workflow.yml').read_bytes())
ck('no-supplementary-group-mutation','setgroups'not in s and 'setgid'not in s and 'setuid'not in s)
ck('one-old-check-removed','os.getgroups()==[1001]'not in s)
for f in P.glob('*.py'):ast.parse(f.read_text())
ck('all-python-ast',True)
for f in P.glob('*.cjs'):subprocess.run(['node','--check',str(f)],check=True,capture_output=True)
ck('all-cjs-parse',True)
(P/'host-groups-regression.json').write_text(json.dumps({'scope':'SOURCE_ONLY_NO_BUILD_OR_REMOTE_EXECUTION','checksPassed':len(checks),'checks':checks},indent=2))
print('PASS',len(checks),'source-local assertions')
