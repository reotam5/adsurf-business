from pathlib import Path,PurePosixPath
import json,hashlib,base64,tarfile,stat,shutil
A=Path('/downloads/ved-npm11-18-authenticated-original.tgz');v=json.load(open('/downloads/ved-webcodecs-lock-review/npm11-18-review/writer-provenance.json'));assert hashlib.sha512(A.read_bytes()).digest()==base64.b64decode(v['integrity'].split('-',1)[1]);B=Path('/downloads/ved-combined-repair-source-v7/lock-generation');R=Path('/downloads/ved-npm11-original-canonical');R.mkdir();F=R/'package';F.mkdir();rows=[];dirs=[];seen=set();mismatches=[];T=Path('/tmp/ved-npm11-18-tool/package')
with tarfile.open(A)as t:
 members=t.getmembers();assert len(members)<=20000;total=0
 for a in members:
  p=PurePosixPath(a.name);assert p.parts[0]=='package'and not p.is_absolute()and '..'not in p.parts and a.name not in seen and(a.isfile()or a.isdir());seen.add(a.name);rel=str(p.relative_to('package'));assert not a.mode&0o7000
  dest=F/rel
  if a.isdir():dest.mkdir(parents=True,exist_ok=True);dest.chmod(a.mode&0o777);dirs.append({'path':rel,'mode':a.mode&0o777});continue
  data=t.extractfile(a).read();total+=len(data);assert len(data)==a.size and total<=64*1024**2;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);dest.chmod(a.mode&0o777);rows.append({'path':rel,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'mode':a.mode&0o777})
# Compare all retained files for explicit mismatch disposition, never normalize old tree.
for a in rows:
 p=T/a['path']
 if not p.exists()or p.is_symlink()or not p.is_file():mismatches.append({'path':a['path'],'kind':'absent_or_nonregular'});continue
 if hashlib.sha256(p.read_bytes()).hexdigest()!=a['sha256']:mismatches.append({'path':a['path'],'kind':'bytes'})
 if stat.S_IMODE(p.stat().st_mode)!=a['mode']:mismatches.append({'path':a['path'],'kind':'mode','archiveMode':a['mode'],'retainedMode':stat.S_IMODE(p.stat().st_mode)})
extra=sorted({str(p.relative_to(T))for p in T.rglob('*')if p.is_file()}-{a['path']for a in rows});assert len(rows)==len({a['path']for a in rows})
pro={'status':'ORIGINAL_ARCHIVE_AUTHENTICATED_CANONICAL_SOURCE_ONLY_RETAINED_TREE_NOT_AUTHENTICATED','version':'11.18.0','source':v['source'],'integrity':v['integrity'],'archiveSHA256':hashlib.sha256(A.read_bytes()).hexdigest(),'archiveBytes':A.stat().st_size,'originalPriorProvenanceSHA256':hashlib.sha256(Path('/downloads/ved-webcodecs-lock-review/npm11-18-review/writer-provenance.json').read_bytes()).hexdigest(),'safeArchiveRegularOnly':True,'files':len(rows),'fileBytes':total,'retainedMismatches':mismatches,'retainedExtraFiles':extra,'retainedTreeUntouched':True,'noFurtherGET':True,'noExecution':True};(B/'writer-source-provenance.json').write_text(json.dumps(pro,indent=2)+'\n');(B/'writer-original-inventory.json').write_text(json.dumps({'files':rows,'explicitArchiveDirectories':dirs},indent=2)+'\n');(B/'writer-input-pins.json').write_text(json.dumps({'version':'11.18.0','nodeVersion':'v22.23.5','sourceAuthentication':'ORIGINAL_ARCHIVE_SHA512_SAFE_CANONICAL_EXTRACTION','originalArchiveSHA256':pro['archiveSHA256'],'originalArchiveIntegrity':v['integrity'],'files':rows},indent=2)+'\n');shutil.copyfile(A,B/'writer-npm11-original.tgz')
print(json.dumps(pro,indent=2))
