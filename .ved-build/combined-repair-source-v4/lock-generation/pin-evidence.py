#!/usr/bin/env python3
# Final owned output inventory. Selfexcluded fixedmanifest only; no content-selected sideeffects.
import pathlib,json,hashlib,time

def pin(output):
 deadline=time.monotonic()+15;rows=[];files=0;total=0
 for p in sorted(output.rglob('*')):
  assert time.monotonic()<deadline
  relative=str(p.relative_to(output))
  if relative=='FINAL-EVIDENCE-PINS.json':continue
  st=p.lstat();assert not p.is_symlink()and(p.is_file()or p.is_dir())
  if p.is_dir():rows.append({'path':relative,'kind':'directory','mode':st.st_mode&0o777});continue
  assert st.st_nlink==1;files+=1;total+=st.st_size;assert files<=25000 and total<=512*1024**2;h=hashlib.sha256()
  with p.open('rb')as f:
   for b in iter(lambda:f.read(1024*1024),b''):assert time.monotonic()<deadline;h.update(b)
  rows.append({'path':relative,'kind':'regular','bytes':st.st_size,'mode':st.st_mode&0o777,'sha256':h.hexdigest()})
 report={'format':'EXHAUSTIVE_FINAL_OWNED_EVIDENCE_V1','selfExcluded':'FINAL-EVIDENCE-PINS.json','files':files,'bytes':total,'rows':rows,'scope':'allactualpathsincludingfailurereceipts/logs/debug/capturedpackuments/cache; manifestcoverscompletedwriterquiescentoutputonly'}
 (output/'FINAL-EVIDENCE-PINS.json').write_text(json.dumps(report,indent=2)+'\n');return report
