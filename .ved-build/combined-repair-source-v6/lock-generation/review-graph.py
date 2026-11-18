#!/usr/bin/env python3
# Data-only graph accounting. A complete delta report is not an acceptance decision.
import pathlib,json,hashlib,sys
oldfile,newfile,out=map(pathlib.Path,sys.argv[1:4]);old=json.loads(oldfile.read_text());new=json.loads(newfile.read_text());assert old['lockfileVersion']==new['lockfileVersion']==3
A=old['packages'];B=new['packages'];rows=[]
for p in sorted(A.keys()|B.keys()):
 a=A.get(p);b=B.get(p)
 if a!=b:rows.append({'path':p,'status':'added'if a is None else'removed'if b is None else'changed','before':a,'after':b,'changedFields':sorted(set(a or {})|set(b or {}))if a is None or b is None else sorted(k for k in a.keys()|b.keys()if a.get(k)!=b.get(k))})
# No claim that unchanged versions equal unchanged resolved/integrity/dev/peer/native/platform fields.
report={'status':'FULL_PATH_AND_FIELD_DELTA_REQUIRES_INDEPENDENT_REVIEW','oldSHA256':hashlib.sha256(oldfile.read_bytes()).hexdigest(),'newSHA256':hashlib.sha256(newfile.read_bytes()).hexdigest(),'oldNodes':len(A),'newNodes':len(B),'allChangedNodes':rows,'unchangedNodes':len(set(A)&set(B))-sum(x['status']=='changed'for x in rows),'rootsBefore':old.get('packages',{}).get(''),'rootsAfter':new.get('packages',{}).get(''),'topLevelFieldDeltas':{k:{'before':old.get(k),'after':new.get(k)}for k in sorted(old.keys()|new.keys())if k!='packages'and old.get(k)!=new.get(k)}}
out.write_text(json.dumps(report,indent=2)+'\n');print('Full graph report written, not adopted:',len(rows),'changed nodes')
