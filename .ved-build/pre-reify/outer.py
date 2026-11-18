#!/usr/bin/env python3
# SOURCE PREPARATION ONLY. No dispatch authority.
import pathlib,subprocess,json,hashlib,os,time,signal,secrets,tarfile,shutil
Q=pathlib.Path(__file__).resolve().parent
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-npm10-pre-reify-evidence';O.mkdir(mode=0o755)
E=O/'container-output';E.mkdir(mode=0o733);os.chmod(E,0o733)
T=pathlib.Path(os.environ['RUNNER_TEMP'])/('ved-npm10-input-'+secrets.token_hex(8));T.mkdir()
image='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'
nonce=secrets.token_hex(8);label='instinct.ved-npm10-pre-reify='+nonce;name='ved-npm10-'+nonce;owned=None;start=time.monotonic();deadline=start+240
active_process=None;cleaning=False;cancel_signal=None
class ControlledCancellation(BaseException):pass
def on_signal(signum,frame):
    global cancel_signal
    cancel_signal=signum
    if not cleaning:raise ControlledCancellation('owned validation cancelled by signal '+str(signum))
signal.signal(signal.SIGTERM,on_signal);signal.signal(signal.SIGINT,on_signal)
# Durable owner record precedes any Docker acquisition/pull/create.
owner={'nonce':nonce,'name':name,'image':image,'commit':os.environ['GITHUB_SHA'],'sourceDirName':T.name}
with (O/'owner.json').open('w')as owner_file:
    owner_file.write(json.dumps(owner,indent=2));owner_file.flush();os.fsync(owner_file.fileno())
owner_dir_fd=os.open(O,os.O_DIRECTORY);os.fsync(owner_dir_fd);os.close(owner_dir_fd)
report={'status':'PREPARATION_NOT_EXECUTED_UNTIL_ADMISSION','nonce':nonce,'imageReference':image,'commit':os.environ['GITHUB_SHA'],'commands':[],'cleanup':[]}
def H(b):return hashlib.sha256(b).hexdigest()
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
def outputs():return sum(p.stat().st_size for p in O.rglob('*')if p.is_file()and not p.is_symlink())
def command(argv,key,seconds):
    global active_process
    limit=min(seconds,max(0,deadline-time.monotonic()));assert limit>0
    out=O/(key+'.stdout');err=O/(key+'.stderr');began=time.monotonic();stop=None
    with out.open('wb')as a,err.open('wb')as b:
        p=subprocess.Popen(argv,stdout=a,stderr=b,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','HOME':str(T)})
        active_process=p
        while p.poll()is None:
            if time.monotonic()-began>limit or outputs()>32*1024**2:
                stop='WALL_OR_OWN_OUTPUT_CAP';os.killpg(p.pid,signal.SIGTERM)
                try:p.wait(timeout=5)
                except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait()
                break
            time.sleep(.25)
    active_process=None
    row={'argv':argv,'exit':p.returncode,'guard':stop,'wallSeconds':time.monotonic()-began,'stdoutSHA256':H(out.read_bytes()),'stderrSHA256':H(err.read_bytes())};report['commands'].append(row);save();assert row['exit']==0 and stop is None,row;return out
try:
    report['status']='RUNNING_PRE_REIFY_ONLY';save()
    # Single admission read, no host-resource polling. No host services modified.
    mem=pathlib.Path('/proc/meminfo').read_text();available=int(next(x.split()[1]for x in mem.splitlines()if x.startswith('MemAvailable:')))*1024;disk=shutil.disk_usage(O).free
    report['admission']={'availableMemoryBytes':available,'freeDiskBytes':disk,'requiredMemoryBytes':1536*1024**2,'requiredDiskBytes':2*1024**3};save();assert available>=1536*1024**2 and disk>=2*1024**3
    pins=json.loads((Q/'pins.json').read_text())
    # Safely unpack only supplied source data. No extracted path escapes or special entries.
    with tarfile.open(Q/'runtime-npm10-source.tgz','r:gz')as tar:
        for m in tar.getmembers():
            assert not pathlib.PurePosixPath(m.name).is_absolute()and'..'not in pathlib.PurePosixPath(m.name).parts
            assert m.isdir()or m.isfile(),('special source archive entry prohibited',m.name)
            if m.isfile():
                dest=T/m.name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(tar.extractfile(m).read());dest.chmod(0o644)
    npm=T/'npm';assert {str(p.relative_to(npm))for p in npm.rglob('*')if p.is_file()}=={r['path']for r in pins['npmSource']}
    for r in pins['npmSource']:assert H((npm/r['path']).read_bytes())==r['sha256']
    report['npmModuleFilesVerified']=len(pins['npmSource']);save()
    # Inspect locally first; one exact-digest pull is the only permitted online container operation.
    probe=subprocess.run(['docker','image','inspect',image],capture_output=True,text=True,timeout=10)
    if probe.returncode:
        report['basePullRequired']=True;save();command(['docker','pull','--platform','linux/amd64',image],'exact-base-pull',75)
    else:report['basePullRequired']=False
    inspect=json.loads(subprocess.check_output(['docker','image','inspect',image],timeout=10))[0];assert inspect['Architecture']=='amd64'and inspect['Os']=='linux';assert any(x.split('@')[-1]==image.split('@')[-1]for x in inspect.get('RepoDigests',[]));report['baseImage']=inspect;save()
    args=['docker','create','--pull','never','--platform','linux/amd64','--name',name,'--label',label,'--memory','768m','--memory-swap','768m','--cpus','1','--pids-limit','32','--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges=true','--log-driver','none','--ulimit','fsize=8388608:8388608','--ulimit','nofile=256:256','--tmpfs','/tmp:rw,nosuid,nodev,size=16777216,mode=1777','--tmpfs','/home/validator:rw,nosuid,nodev,size=4194304,uid=1000,gid=1000,mode=0700','--tmpfs','/case/cache:rw,nosuid,nodev,size=33554432,uid=1000,gid=1000,mode=0700','--mount','type=bind,src='+str(Q)+',dst=/case/input,readonly','--mount','type=bind,src='+str(npm)+',dst=/case/npm,readonly','--mount','type=bind,src='+str(E)+',dst=/case/output','--workdir','/case/input/stage','--env','HOME=/home/validator','--env','TMPDIR=/tmp','--env','npm_config_cache=/case/cache','--env','npm_config_offline=true','--env','npm_config_userconfig=/dev/null','--env','npm_config_globalconfig=/dev/null','--entrypoint','node',image,'--max-old-space-size=512','/case/input/validate-pre-reify.cjs']
    created=command(args,'container-create',10);owned=created.read_text().strip();assert len(owned)==64
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];h=state['HostConfig'];assert state['Image']==inspect['Id']and state['Name']=='/'+name and state['Config']['Labels'].get('instinct.ved-npm10-pre-reify')==nonce
    assert h['Memory']==805306368 and h['MemorySwap']==805306368 and h['PidsLimit']==32 and h['NanoCpus']==1000000000 and h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and not h.get('PortBindings')and h['CapDrop']==['ALL']and state['Config']['User']=='1000:1000'
    expected={('/case/input',str(Q),False),('/case/npm',str(npm),False),('/case/output',str(E),True)};assert {(m['Destination'],m['Source'],m['RW'])for m in state['Mounts']if m['Type']=='bind'}==expected
    assert h['LogConfig']['Type']=='none'and h['SecurityOpt']==['no-new-privileges=true'];assert {(u['Name'],u['Soft'],u['Hard'])for u in h['Ulimits']}=={('fsize',8388608,8388608),('nofile',256,256)}
    assert state['Config']['Entrypoint']==['node']and state['Config']['Cmd']==['--max-old-space-size=512','/case/input/validate-pre-reify.cjs']
    assert {x.split('=',1)[0]for x in state['Config']['Env']}=={'PATH','NODE_VERSION','YARN_VERSION','HOME','TMPDIR','npm_config_cache','npm_config_offline','npm_config_userconfig','npm_config_globalconfig'}
    assert h['Tmpfs']=={'/tmp':'rw,nosuid,nodev,size=16777216,mode=1777','/home/validator':'rw,nosuid,nodev,size=4194304,uid=1000,gid=1000,mode=0700','/case/cache':'rw,nosuid,nodev,size=33554432,uid=1000,gid=1000,mode=0700'}
    report['containerInspect']=state;save();command(['docker','start','--attach',owned],'pre-reify',90)
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];report['terminal']=state['State'];assert not state['State']['Running']and not state['State']['OOMKilled']and state['State']['ExitCode']==0
    result=json.loads((E/'actual-result.json').read_text());assert result['status']=='PRE_REIFY_GATE_PASS_ONLY'and result['stageUnchanged'];report['status']='PRE_REIFY_ONLY_PENDING_INDEPENDENT_GRAPH_REVIEW'
except BaseException as error:
    report['status']='BLOCKED_NOT_INSTALL_ADMISSION';report['failure']={'name':type(error).__name__,'message':str(error)}
finally:
    # Repeated TERM/INT cannot re-enter cleanup. SIGKILL is covered by workflow fallback.
    cleaning=True;cleanup_deadline=time.monotonic()+45
    def remaining(wanted):
        left=cleanup_deadline-time.monotonic();assert left>0,'cleanup deadline'
        return min(wanted,left)
    def cleanup_read(argv,wanted=10):return subprocess.check_output(argv,timeout=remaining(wanted))
    def cleanup_run(argv,wanted=10):return subprocess.run(argv,check=True,timeout=remaining(wanted))
    try:
        if active_process is not None and active_process.poll() is None:
            os.killpg(active_process.pid,signal.SIGTERM)
            try:active_process.wait(timeout=remaining(5))
            except subprocess.TimeoutExpired:os.killpg(active_process.pid,signal.SIGKILL);active_process.wait(timeout=remaining(3))
        active_process=None
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['ownedCliCleanupFailure']={'name':type(error).__name__,'message':str(error)}
    report['cancelSignal']=cancel_signal
    # Independent exact-nonce recovery, including a create whose stdout was lost.
    try:
        ids=cleanup_read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().split()
        for cid in ids:
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];assert z['Name']=='/'+name and z['Config']['Labels'].get('instinct.ved-npm10-pre-reify')==nonce and z['Config']['Image']==image
            if z['State']['Running']:cleanup_run(['docker','stop','--time','5',cid])
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];assert not z['State']['Running'];report['cleanup'].append({'container':cid,'terminal':z['State']});cleanup_run(['docker','rm','--volumes',cid])
        assert not cleanup_read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().strip();report['exactNonceContainersAbsent']=True
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['cleanupFailure']={'name':type(error).__name__,'message':str(error)}
    try:shutil.rmtree(T);report['disposableSourceRemoved']=not T.exists()
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['sourceCleanupFailure']={'name':type(error).__name__,'message':str(error)}
    report['wallSeconds']=time.monotonic()-start
    pins=[]
    for f in sorted(O.rglob('*')):
        if f.is_file()and not f.is_symlink()and f.name not in ['receipt.json','evidence-pins.json']:pins.append({'path':str(f.relative_to(O)),'bytes':f.stat().st_size,'sha256':H(f.read_bytes())})
    (O/'evidence-pins.json').write_text(json.dumps(pins,indent=2));save()
raise SystemExit(0 if report['status']=='PRE_REIFY_ONLY_PENDING_INDEPENDENT_GRAPH_REVIEW'else 1)
