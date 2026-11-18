from pathlib import Path,PurePosixPath
import json,requests,hashlib,base64,tarfile,stat,time
P=Path('/downloads/ved-webcodecs-lock-review/npm11-18-review/writer-provenance.json');v=json.loads(P.read_text());assert v['source']=='https://registry.npmjs.org/npm/-/npm-11.18.0.tgz';assert v['version']=='11.18.0';start=time.monotonic();r=requests.get(v['source'],timeout=(10,30),stream=True,allow_redirects=False);assert r.status_code==200;b=bytearray()
for chunk in r.iter_content(65536):
 assert time.monotonic()-start<60;b.extend(chunk);assert len(b)<=32*1024**2
alg,d=v['integrity'].split('-',1);assert alg=='sha512'and hashlib.sha512(b).digest()==base64.b64decode(d)
A=Path('/downloads/ved-npm11-18-authenticated-original.tgz');A.write_bytes(b);T=Path('/tmp/ved-npm11-18-tool/package');rows=[];dirs=[]
with tarfile.open(A)as t:
 members=t.getmembers();assert len(members)<=20000;seen=set();total=0
 for a in members:
  p=PurePosixPath(a.name);assert p.parts[0]=='package'and not p.is_absolute()and '..'not in p.parts and a.name not in seen and(a.isfile()or a.isdir());seen.add(a.name);rel=str(p.relative_to('package'));f=T/rel;assert not f.is_symlink()
  if a.isdir():assert f.is_dir();dirs.append({'path':rel,'archiveMode':a.mode&0o777,'retainedMode':f.stat().st_mode&0o777});continue
  total+=a.size;assert total<=64*1024**2;data=t.extractfile(a).read();st=f.lstat();assert stat.S_ISREG(st.st_mode)and st.st_nlink==1 and st.st_size==a.size and data==f.read_bytes();assert stat.S_IMODE(st.st_mode)==a.mode&0o777,(rel,oct(st.st_mode&0o777),oct(a.mode));rows.append({'path':rel,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'mode':a.mode&0o777})
 assert {str(p.relative_to(T))for p in T.rglob('*')if p.is_file()}=={a['path']for a in rows}
out={'status':'ORIGINAL_ARCHIVE_SHA512_AND_FULL_EXTRACTED_TREE_REAUTHENTICATED','source':v['source'],'sourcePriorProvenanceSHA256':hashlib.sha256(P.read_bytes()).hexdigest(),'integrity':v['integrity'],'archiveSHA256':hashlib.sha256(b).hexdigest(),'archiveBytes':len(b),'requestCount':1,'redirects':False,'wallSeconds':time.monotonic()-start,'files':rows,'directoriesObserved':dirs,'fullRetainedRegularFileBytesAndModesMatch':True,'noExecution':True};Path('/downloads/ved-npm11-18-full-reauth.json').write_text(json.dumps(out,indent=2)+'\n');print(json.dumps({k:v for k,v in out.items()if k not in['files','directoriesObserved']},indent=2));print('files',len(rows),'bytes',total)
