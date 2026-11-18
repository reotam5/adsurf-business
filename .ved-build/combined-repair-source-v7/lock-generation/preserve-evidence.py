#!/usr/bin/env python3
# Own fixed evidence paths only. Never interprets package text as code or selection instructions.
import pathlib,json,hashlib,os,time

def preserve(temp,output,deadline):
 rows=[];used=0;cap=64*1024**2;receiptPath=output/'preserved-evidence.json';prior=json.loads(receiptPath.read_text())if receiptPath.exists()else{'passes':[],'rows':[]};assert len(prior['passes'])<2,'only normal and fallback preservation passes'
 # Audit all introduced directories before any evidence move or deletion. No mode repairs.
 sourceDirectories=[]
 for p in [temp,*sorted(temp.rglob('*'))]:
  assert time.monotonic()<deadline
  st=p.lstat();assert not p.is_symlink()and(p.is_file()or p.is_dir())
  if p.is_dir():sourceDirectories.append({'path':str(p.relative_to(temp)),'uid':st.st_uid,'gid':st.st_gid,'mode':st.st_mode&0o777})
 generated=temp/'generated'
 if generated.exists():
  introduced=[r for r in sourceDirectories if r['path']=='generated'or r['path'].startswith('generated/')]
  assert {r['path']for r in introduced}=={'generated','generated/npm-debug'}
  assert all(r['uid']==os.geteuid()and r['mode']==0o733 for r in introduced)

 # Command stdout/stderr already reside in O. Retain exact inner npm failure and receipt before destructivecleanup.
 fixed=[('capture-receipt.json',4*1024**2),('generated/npm.stdout',8*1024**2),('generated/npm.stderr',8*1024**2),('generated/lock-generation-receipt.json',4*1024**2),('generated/terminal-workingtree-debug.json',8*1024**2),('generated/candidate-package-lock.json',16*1024**2),('native-cache/cache-pins.json',8*1024**2),('native-cache/cache-failure-receipt.json',4*1024**2)]
 dest=output/'retained-terminal-evidence';dest.mkdir(exist_ok=True)
 for relative,limit in fixed:
  assert time.monotonic()<deadline
  src=temp/relative
  if not src.exists():continue
  for parent in [src,*src.parents]:
   if parent==temp.parent:break
   assert not parent.is_symlink()
  st=src.lstat();assert src.is_file()and st.st_nlink==1;take=min(st.st_size,limit,cap-used);assert take>=0;target=dest/relative;target.parent.mkdir(parents=True,exist_ok=True)
  with src.open('rb')as f:data=f.read(take)
  target.write_bytes(data);used+=len(data);rows.append({'source':relative,'originalBytes':st.st_size,'retainedBytes':len(data),'complete':len(data)==st.st_size,'retainedSHA256':hashlib.sha256(data).hexdigest()})
 # Boundeddebugsource ordinalfiles, no package-controlled destinations.
 debug=temp/'generated/npm-debug'
 if debug.exists():
  assert not debug.is_symlink();names=sorted(debug.iterdir());assert len(names)<=32
  for index,src in enumerate(names):
   assert time.monotonic()<deadline;st=src.lstat();assert src.is_file()and not src.is_symlink()and st.st_nlink==1 and st.st_size<=2*1024**2;data=src.read_bytes();used+=len(data);assert used<=cap;target=dest/'generated/npm-debug'/(str(index).zfill(3)+'.log');target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data);rows.append({'source':str(src.relative_to(temp)),'originalBytes':len(data),'retainedBytes':len(data),'complete':True,'retainedSHA256':hashlib.sha256(data).hexdigest()})
 # Preserve complete cache/capturedbytes by same-filesystem renames only after writer termination.
 for name,bound in [('native-cache',256*1024**2),('captured',128*1024**2)]:
  src=temp/name;target=output/('retained-'+name)
  if not src.exists()or target.exists():continue
  size=0;count=0;safe=True
  for p in src.rglob('*'):
   assert time.monotonic()<deadline;st=p.lstat();count+=1
   if p.is_symlink()or not(p.is_dir()or p.is_file())or(p.is_file()and st.st_nlink!=1):safe=False;break
   if p.is_file():size+=st.st_size
   if size>bound or count>20000:safe=False;break
  if safe:src.rename(target)
  rows.append({'source':name,'retainedWholeDirectory':safe,'count':count,'bytesObserved':size,'bound':bound})
 remainingDirectories=[]
 for p in [temp,*sorted(temp.rglob('*'))]:
  assert time.monotonic()<deadline
  st=p.lstat();assert not p.is_symlink()and(p.is_file()or p.is_dir())
  if p.is_dir():remainingDirectories.append({'path':str(p.relative_to(temp)),'uid':st.st_uid,'gid':st.st_gid,'mode':st.st_mode&0o777})
 merged={r['source']:r for r in prior['rows']}
 for r in rows:
  old=merged.get(r['source'])
  if old is not None:assert old==r,'retained source changed between writer-quiescent passes'
  merged[r['source']]=r
 receipt={'scope':'FIXED_OWNED_FAILURE_OR_TERMINAL_EVIDENCE_NO_CONTINUATION','passes':prior['passes']+[{'ordinal':len(prior['passes'])+1,'sourceDirectoryAudit':sourceDirectories,'rows':rows}],'rows':[merged[k]for k in sorted(merged)],'remainingTempDirectoryAudit':remainingDirectories,'remainingTempCleanupEligible':all(r['uid']==os.geteuid()and r['mode']&0o300==0o300 for r in remainingDirectories)};receiptPath.write_text(json.dumps(receipt,indent=2)+'\n');return receipt
