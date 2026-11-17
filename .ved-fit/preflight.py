#!/usr/bin/env python3
"""Read-only first stage, runnable only within separately authorized attempt."""
import argparse,json,pathlib,os,platform,shutil,subprocess,time
p=argparse.ArgumentParser();p.add_argument('--path',required=True);p.add_argument('--out',required=True);a=p.parse_args();out=pathlib.Path(a.out);out.mkdir(parents=True,exist_ok=True)
r={'observedAtEpoch':time.time(),'architecture':platform.machine(),'uid':os.getuid(),'dockerExecutable':shutil.which('docker'),'disk':shutil.disk_usage(a.path)._asdict(),'memory':{k:int(v.split()[0])*1024 for k,v in(line.split(':',1)for line in pathlib.Path('/proc/meminfo').read_text().splitlines())if k in ['MemTotal','MemAvailable']}}
cg=pathlib.Path('/sys/fs/cgroup/memory.max');r['cgroupMemoryMax']=cg.read_text().strip()if cg.exists()else None
try:
 assert r['dockerExecutable'],'no Docker executable'
 info=subprocess.check_output(['docker','info','--format','{{json .}}'],timeout=10);r['docker']=json.loads(info)
 mount=subprocess.check_output(['findmnt','-J','-T',a.path],timeout=5);r['filesystem']=json.loads(mount)
 required=9*1024**3+768*1024**2;r['authoredMemoryBudget']=required;r['budgetExplanation']='carrier6GiB+converter2GiB+PG768MiB+authored1GiB host reserve, not measured peak or vendor minimum'
 assert r['architecture']=='x86_64'and r['docker']['Architecture']=='x86_64'
 assert r['memory']['MemAvailable']>=required and r['docker']['MemTotal']>=required,'measured memory below conservative fixed-envelope budget'
 if r['cgroupMemoryMax']not in [None,'max']:assert int(r['cgroupMemoryMax'])>=required
 assert r['disk']['free']>=8*1024**3,'less than unchanged spool8GiB available even before build'
 assert all(x['fstype']!='tmpfs'for x in r['filesystem']['filesystems'])
 r['fitForNextPreparationStage']=True;r['notProof']='Build disk growth and postbuild available memory/disk must be rechecked; not runtime qualification.'
except Exception as e:r['failure']={'type':type(e).__name__,'message':str(e)};r['fitForNextPreparationStage']=False
finally:(out/'capacity.json').write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(r,indent=2))
raise SystemExit(0 if r['fitForNextPreparationStage']else 1)
