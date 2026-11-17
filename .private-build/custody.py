"""Lock-derived dependency classification. Never suppress ordinary source drift."""
import hashlib,json,os,pathlib

def layout(lock):
 packages=[];containers={'node_modules'};bins={}
 for name,meta in lock['packages'].items():
  p=pathlib.PurePosixPath(name)
  if not name or 'node_modules' not in p.parts or p.parts[0]=='node_modules':continue
  assert not p.is_absolute() and '..' not in p.parts
  # This candidate has six direct workspace package locations, not recursive nesting.
  assert p.parts.count('node_modules')==1
  i=p.parts.index('node_modules');root=pathlib.PurePosixPath(*p.parts[:i+1]);packages.append(name);containers.add(str(root))
  if len(p.parts[i+1:])==2:containers.add(str(root/p.parts[i+1]))
  assert len(p.parts[i+1:]) in (1,2) and (len(p.parts[i+1:])==1 or p.parts[i+1].startswith('@'))
  b=meta.get('bin',{})
  if isinstance(b,str):b={p.name:b}
  for command,target in b.items():
   assert command and '/' not in command and command not in ('.','..')
   t=pathlib.PurePosixPath(target);assert not t.is_absolute() and '..' not in t.parts
   key=str(root/'.bin'/command);assert key not in bins
   bins[key]=str(p/t);containers.add(str(root/'.bin'))
 return {'packages':sorted(packages),'containers':sorted(containers),'bins':bins}

def dependency(rel,spec):
 s=str(rel)
 return s in spec['containers'] or s in spec['bins'] or rel.parts[0]=='node_modules' or any(s==p or s.startswith(p+'/') for p in spec['packages'])

def vector(root,spec,kind):
 assert kind in ('source','dependencies');rows={};root=root.resolve()
 for p in root.rglob('*'):
  rel=p.relative_to(root);dep=dependency(rel,spec)
  if dep!=(kind=='dependencies'):continue
  st=p.lstat();s=str(rel)
  if s in spec['containers']:assert p.is_dir() and not p.is_symlink(),'dependency_container_type'
  if s in spec['bins']:
   assert p.is_symlink() and p.resolve()==root/spec['bins'][s],'dependency_bin_target'
  if p.is_symlink():
   assert p.resolve().is_relative_to(root),'external_symlink';rows[s]=['link',st.st_mode&0o777,os.readlink(p)]
  elif p.is_dir():rows[s]=['dir',st.st_mode&0o777]
  else:
   assert p.is_file() and st.st_nlink==1,'nonordinary';rows[s]=['file',st.st_mode&0o777,st.st_size,hashlib.sha256(p.read_bytes()).hexdigest()]
 return rows

def compare(before,after,label):
 added=sorted(set(after)-set(before));removed=sorted(set(before)-set(after));changed=sorted(k for k in set(before)&set(after) if before[k]!=after[k])
 if added or removed or changed:
  # Values contain only type/mode/size/hash or relative dependency link target, never contents.
  safe=lambda names:[{'path':n,'before':before.get(n),'after':after.get(n)} for n in names[:100]]
  print('CI_CUSTODY_DIFF',json.dumps({'label':label,'counts':{'added':len(added),'removed':len(removed),'changed':len(changed)},'added':safe(added),'removed':safe(removed),'changed':safe(changed),'truncated':any(len(x)>100 for x in (added,removed,changed))}),flush=True)
  raise AssertionError(label)
