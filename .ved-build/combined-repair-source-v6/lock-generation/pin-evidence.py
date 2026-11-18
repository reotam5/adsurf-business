#!/usr/bin/env python3
# Transport inventory: exact regular bytes and implied parents, not ZIP modes/empty dirs.
import pathlib,json,hashlib,time

def pin(output):
 deadline=time.monotonic()+15;rows=[];directories=[];total=0;implied=set()
 for p in sorted(output.rglob('*')):
  assert time.monotonic()<deadline
  relative=str(p.relative_to(output))
  if relative=='FINAL-EVIDENCE-PINS.json':continue
  st=p.lstat();assert not p.is_symlink()and(p.is_file()or p.is_dir())
  if p.is_dir():directories.append({'path':relative,'uid':st.st_uid,'gid':st.st_gid,'mode':st.st_mode&0o777});continue
  assert st.st_nlink==1;total+=st.st_size;assert len(rows)<25000 and total<=512*1024**2;h=hashlib.sha256()
  with p.open('rb')as f:
   for b in iter(lambda:f.read(1024*1024),b''):assert time.monotonic()<deadline;h.update(b)
  rows.append({'path':relative,'bytes':st.st_size,'sha256':h.hexdigest()})
  implied.update(str(a)for a in pathlib.PurePosixPath(relative).parents if str(a)!='.')
 report={'format':'REGULAR_BYTES_AND_IMPLIED_PARENTS_TRANSPORT_V2','selfExcluded':'FINAL-EVIDENCE-PINS.json','files':len(rows),'bytes':total,'rows':rows,'impliedParentDirectories':sorted(implied),'observedSourceDirectories':directories,'observedEmptyDirectoriesNotTransportRequired':sorted(a['path']for a in directories if not any((output/a['path']).iterdir())),'scope':'writer-quiescent exact regular path bytes hashes plus impliedparents; source directory ownership/modes/emptydirs are recorded observations only, not ZIP transport assertions; no transport mode claim'}
 (output/'FINAL-EVIDENCE-PINS.json').write_text(json.dumps(report,indent=2)+'\n');return report
