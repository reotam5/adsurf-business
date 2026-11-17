"""Exact nonce-labelled disposable CI resources only, never broad prune."""
import json,os,pathlib,re,subprocess
LABEL='store.adsurf.acceptance-nonce'
def run(args):return subprocess.check_output(['docker']+args,text=True,stderr=subprocess.STDOUT,timeout=30).strip()
def cleanup(state):
 nonce=state['nonce'];assert re.fullmatch(r'[a-f0-9]{32}',nonce)
 receipt=[]
 for kind,listing in [('container',['ps','-aq','--no-trunc']),('network',['network','ls','-q','--no-trunc']),('image',['image','ls','-q','--no-trunc'])]:
  ids=set(run(listing+['--filter','label='+LABEL+'='+nonce]).split())
  for ident in sorted(ids):
   obj=json.loads(run([kind,'inspect',ident]))[0];labels=(obj.get('Config')or{}).get('Labels',{}) if kind in ('container','image') else obj.get('Labels',{})
   if not labels or labels.get(LABEL)!=nonce:raise ValueError('Cleanup custody mismatch')
   if kind=='container':
    if any(m['Type']=='volume'for m in obj.get('Mounts',[])):raise ValueError('Unexpected volume: retain for review')
    run(['container','rm','--force',ident])
   elif kind=='network':run(['network','rm',ident])
   else:run(['image','rm',ident])
   remaining=run(listing+['--filter','label='+LABEL+'='+nonce]).split()
   if ident in remaining:raise ValueError('Cleanup absence failed')
   receipt.append({'kind':kind,'id':ident,'removed':True})
 if state.get('baseTag'):
  tag=state['baseTag'];expected=state['candidateImageId']
  if tag!='adsurf-acceptance-base:'+nonce:raise ValueError('Unknown base tag')
  refs=run(['image','ls','-q','--no-trunc',tag]).split()
  if refs:
   if len(refs)!=1 or refs[0]!=expected:raise ValueError('Base tag custody mismatch')
   obj=json.loads(run(['image','inspect',tag]))[0]
   if obj['Id']!=expected:raise ValueError('Base image changed')
   run(['image','rm',tag])
   if run(['image','ls','-q','--no-trunc',tag]):raise ValueError('Base tag remains')
   receipt.append({'kind':'base-tag','tag':tag,'imageId':expected,'removed':True})
 return receipt
if __name__=='__main__':
 out=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-docker-evidence';p=out/'owned.json'
 if p.exists():(out/'cleanup-fallback.json').write_text(json.dumps(cleanup(json.loads(p.read_text())),indent=2)+'\n')
