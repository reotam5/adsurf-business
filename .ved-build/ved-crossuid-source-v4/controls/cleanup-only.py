#!/usr/bin/env python3
# Workflow-always fallback. Only the durable exact-nonce owner can select resources.
import os,pathlib,json,re,subprocess,time,shutil,runpy
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-peer-lock-evidence';O.mkdir(exist_ok=True)
report={'status':'CLEANUP_PENDING','containers':[]};deadline=time.monotonic()+45
expected_image='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'
def left(wanted):
    remain=deadline-time.monotonic();assert remain>0,'fallback cleanup deadline';return min(remain,wanted)
def read(argv):return subprocess.check_output(argv,timeout=left(10))
def run(argv):return subprocess.run(argv,check=True,timeout=left(10))
try:
    owner_path=O/'owner.json'
    if not owner_path.exists():
        # Owner write strictly precedes acquisition. Missing owner never authorizes a broad search.
        report['status']='NO_OWNER_RECORD_NO_RESOURCE_SEARCH';report['exactNonceContainersAbsent']=None
    else:
        owner=json.loads(owner_path.read_text());nonce=owner['nonce'];assert re.fullmatch('[0-9a-f]{16}',nonce);assert owner['name']=='ved-peer-lock-'+nonce and owner['image']==expected_image;assert re.fullmatch('[0-9a-f]{40}',owner['commit'])and owner['commit']==os.environ['GITHUB_SHA'];assert re.fullmatch('ved-peer-lock-input-[0-9a-f]{16}',owner['sourceDirName']);assert owner['tempIdentity']['uid']==os.geteuid()and owner['tempIdentity']['mode']==0o700;report['owner']=owner;label='instinct.ved-peer-lock='+nonce
        for cid in read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().split():
            assert re.fullmatch('[0-9a-f]{64}',cid);z=json.loads(read(['docker','inspect',cid]))[0];assert z['Name']in ['/'+owner['name']+'-cache','/'+owner['name']+'-generate']and z['Config']['Image']==expected_image and z['Config']['Labels'].get('instinct.ved-peer-lock')==nonce
            if z['State']['Running']:run(['docker','stop','--time','5',cid])
            z=json.loads(read(['docker','inspect',cid]))[0];assert not z['State']['Running'];report['containers'].append({'id':cid,'terminal':z['State']});(O/'fallback-cleanup.json').write_text(json.dumps(report,indent=2));run(['docker','rm','--volumes',cid])
        assert not read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().strip();report['exactNonceContainersAbsent']=True
        source_root=pathlib.Path(os.environ['RUNNER_TEMP'])/owner['sourceDirName'];assert not source_root.is_symlink()
        if source_root.exists():
            st=source_root.lstat();assert {'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'mode':st.st_mode&0o777}==owner['tempIdentity'];report['preservedEvidence']=runpy.run_path(str(pathlib.Path(__file__).resolve().parent/'preserve-evidence.py'))['preserve'](source_root,O,deadline);assert report['preservedEvidence']['remainingTempCleanupEligible'];assert time.monotonic()<deadline;shutil.rmtree(source_root)
        report['disposableSourceAbsent']=not source_root.exists();report['status']='EXACT_NONCE_FALLBACK_CLEAN'
except BaseException as error:report['status']='BLOCKED_CLEANUP';report['error']={'name':type(error).__name__,'message':str(error)}
finally:
 (O/'fallback-cleanup.json').write_text(json.dumps(report,indent=2))
 runpy.run_path(str(pathlib.Path(__file__).resolve().parent/'pin-evidence.py'))['pin'](O)
raise SystemExit(0 if report['status']in ['EXACT_NONCE_FALLBACK_CLEAN','NO_OWNER_RECORD_NO_RESOURCE_SEARCH']else 1)
