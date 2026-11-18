#!/usr/bin/env python3
# Workflow-always fallback. Only the durable exact-nonce owner can select resources.
import os,pathlib,json,re,subprocess,time,shutil
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-candidate-compiler-evidence';O.mkdir(exist_ok=True)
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
        owner=json.loads(owner_path.read_text());nonce=owner['nonce'];assert re.fullmatch('[0-9a-f]{16}',nonce);assert owner['name']=='ved-candidate-compiler-'+nonce and owner['image']==expected_image;assert re.fullmatch('[0-9a-f]{40}',owner['commit'])and owner['commit']==os.environ['GITHUB_SHA'];assert re.fullmatch('ved-candidate-compiler-input-[0-9a-f]{16}',owner['sourceDirName']);assert owner['tempIdentity']['uid']==os.geteuid()and owner['tempIdentity']['mode']==0o700;report['owner']=owner;label='instinct.ved-candidate-compiler='+nonce
        for cid in read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().split():
            assert re.fullmatch('[0-9a-f]{64}',cid);z=json.loads(read(['docker','inspect',cid]))[0];assert z['Name']in ['/'+owner['name']+'-install','/'+owner['name']+'-compiler']and z['Config']['Image']==expected_image and z['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce
            if z['State']['Paused']:
                report['containers'].append({'id':cid,'terminal':z['State'],'forcedRemovalFromPaused':True});(O/'fallback-cleanup.json').write_text(json.dumps(report,indent=2));run(['docker','rm','--force','--volumes',cid]);continue
            if z['State']['Running']:run(['docker','stop','--time','5',cid])
            z=json.loads(read(['docker','inspect',cid]))[0];report['containers'].append({'id':cid,'terminal':z['State']});(O/'fallback-cleanup.json').write_text(json.dumps(report,indent=2));assert not z['State']['Running'];run(['docker','rm','--volumes',cid])
        assert not read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().strip();report['exactNonceContainersAbsent']=True
        source_root=pathlib.Path(os.environ['RUNNER_TEMP'])/owner['sourceDirName'];assert not source_root.is_symlink()
        if source_root.exists():
            st=source_root.lstat();assert {'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'mode':st.st_mode&0o777}==owner['tempIdentity']
            stage=owner.get('durableStage')
            if stage and (source_root/stage['name']).exists():
                import runpy
                P=pathlib.Path(__file__).resolve().parent;intentpath=O/'stage-cleanup-owner.json'
                if intentpath.exists():
                    # Recovery only. Never repeat the helper or issue a new cleanup acquisition.
                    intent=json.loads(intentpath.read_text());cn=intent['nonce'];assert re.fullmatch('[0-9a-f]{16}',cn)and intent['name']=='ved-stage-cleanup-'+cn and intent['stage']==stage and intent['image']==expected_image
                    import hashlib
                    assert hashlib.sha256((P/'stage-cleanup-helper.cjs').read_bytes()).hexdigest()==intent['helperSHA256']
                    clabel='instinct.ved-stage-cleanup='+cn
                    for cid in read(['docker','ps','-aq','--no-trunc','--filter','label='+clabel]).decode().split():
                        z=json.loads(read(['docker','inspect',cid]))[0];assert z['Name']=='/'+intent['name']and z['Config']['Image']==expected_image and z['Config']['Labels'].get('instinct.ved-stage-cleanup')==cn;run(['docker','rm','--force','--volumes',cid])
                    assert not read(['docker','ps','-aq','--no-trunc','--filter','label='+clabel]).decode().strip();report['exactCleanupNonceAbsent']=True
                    root=source_root/stage['name'];controls=runpy.run_path(str(P/'durable-stage.py'));assert controls['ident'](root.lstat())==stage['identity']and not root.is_symlink();assert next(root.iterdir(),None)is None,'residual nonempty stage; no helper retry allowed';root.rmdir();prior=json.loads((O/'stage-cleanup-receipt.json').read_text())if (O/'stage-cleanup-receipt.json').exists()else{};report['normalCleanupHelperExit0']=prior.get('normalHelperExit0')is True;assert report['normalCleanupHelperExit0'],'resources absent/empty but original helper exit0 unverified'
                else:
                    cleanup_end=min(deadline,owner.get('cleanupDeadlineMonotonic',deadline));assert time.monotonic()<cleanup_end,'no original cleanup time left for helper acquisition'
                    report['stageCleanup']=runpy.run_path(str(P/'stage-cleanup-host.py'))['clean'](source_root,O,P,owner,cleanup_end)
            assert not stage or not (source_root/stage['name']).exists();shutil.rmtree(source_root)
        report['disposableSourceAbsent']=not source_root.exists();report['status']='EXACT_NONCE_FALLBACK_CLEAN'
except BaseException as error:report['status']='BLOCKED_CLEANUP';report['error']={'name':type(error).__name__,'message':str(error)}
finally:(O/'fallback-cleanup.json').write_text(json.dumps(report,indent=2))
raise SystemExit(0 if report['status']in ['EXACT_NONCE_FALLBACK_CLEAN','NO_OWNER_RECORD_NO_RESOURCE_SEARCH']else 1)
