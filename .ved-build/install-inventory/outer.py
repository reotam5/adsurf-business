#!/usr/bin/env python3
# SOURCE PREPARATION ONLY. No dispatch authority.
import pathlib,subprocess,json,hashlib,os,time,signal,secrets,tarfile,shutil,runpy
Q=pathlib.Path(__file__).resolve().parent
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-candidate-install-evidence';O.mkdir(mode=0o755)
E=O/'container-output';E.mkdir(mode=0o733);os.chmod(E,0o733)
T=pathlib.Path(os.environ['RUNNER_TEMP'])/('ved-candidate-install-input-'+secrets.token_hex(8));T.mkdir(mode=0o700)
image='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'
nonce=secrets.token_hex(8);label='instinct.ved-candidate-install='+nonce;name='ved-candidate-install-'+nonce;owned=None;start=time.monotonic();deadline=start+900
active_process=None;cleaning=False;cancel_signal=None
class ControlledCancellation(BaseException):pass
def on_signal(signum,frame):
    global cancel_signal
    cancel_signal=signum
    if not cleaning:raise ControlledCancellation('owned validation cancelled by signal '+str(signum))
signal.signal(signal.SIGTERM,on_signal);signal.signal(signal.SIGINT,on_signal)
# Durable owner record precedes any Docker acquisition/pull/create.
owner={'nonce':nonce,'name':name,'image':image,'commit':os.environ['GITHUB_SHA'],'sourceDirName':T.name,'tempIdentity':{'device':T.lstat().st_dev,'inode':T.lstat().st_ino,'uid':T.lstat().st_uid,'mode':T.lstat().st_mode&0o777}}
with (O/'owner.json').open('w')as owner_file:
    owner_file.write(json.dumps(owner,indent=2));owner_file.flush();os.fsync(owner_file.fileno())
owner_dir_fd=os.open(O,os.O_DIRECTORY);os.fsync(owner_dir_fd);os.close(owner_dir_fd)
report={'status':'PREPARATION_NOT_EXECUTED_UNTIL_ADMISSION','nonce':nonce,'imageReference':image,'commit':os.environ['GITHUB_SHA'],'commands':[],'cleanup':[]}
def H(b):return hashlib.sha256(b).hexdigest()
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
def outputs():return sum(p.stat().st_size for p in O.rglob('*')if p.is_file()and not p.is_symlink())
def command(argv,key,seconds,require_success=True):
    global active_process
    limit=min(seconds,max(0,deadline-time.monotonic()));assert limit>0
    out=O/(key+'.stdout');err=O/(key+'.stderr');began=time.monotonic();stop=None
    with out.open('wb')as a,err.open('wb')as b:
        p=subprocess.Popen(argv,stdout=a,stderr=b,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','HOME':str(T)})
        active_process=p
        while p.poll()is None:
            if time.monotonic()-began>limit or outputs()>192*1024**2:
                stop='WALL_OR_OWN_OUTPUT_CAP';os.killpg(p.pid,signal.SIGTERM)
                try:p.wait(timeout=5)
                except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait()
                break
            time.sleep(.25)
    active_process=None
    row={'argv':argv,'exit':p.returncode,'guard':stop,'wallSeconds':time.monotonic()-began,'stdoutSHA256':H(out.read_bytes()),'stderrSHA256':H(err.read_bytes())};report['commands'].append(row);save()
    if require_success:assert row['exit']==0 and stop is None,row
    return out
try:
    report['status']='RUNNING_NORMAL_INSTALL_INVENTORY';save()
    # Single admission read, no host-resource polling. No host services modified.
    mem=pathlib.Path('/proc/meminfo').read_text();available=int(next(x.split()[1]for x in mem.splitlines()if x.startswith('MemAvailable:')))*1024;disk=shutil.disk_usage(O).free
    report['admission']={'availableMemoryBytes':available,'freeDiskBytes':disk,'requiredMemoryBytes':5*1024**3,'requiredDiskBytes':4*1024**3};save();assert available>=5*1024**3 and disk>=4*1024**3
    repo=Q.parents[1];assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo,text=True).strip()==os.environ['GITHUB_SHA'];assert not subprocess.check_output(['git','status','--porcelain'],cwd=repo,text=True).strip()
    custody=json.loads((Q/'repository-reference.json').read_text())
    current_index_modes={line.split('\t',1)[1]:line.split()[0]for line in subprocess.check_output(['git','ls-files','-s'],cwd=repo,text=True).splitlines()}
    for row in custody:
        if row['path']=='.github/workflows/private-ved-asr-build.yml'or row['path'].startswith('.ved-build/install-inventory/'):continue
        f=repo/row['path'];assert not f.is_symlink()and f.is_file()and H(f.read_bytes())==row['sha256'],row['path'];assert current_index_modes[row['path']]==row['gitMode'],row['path']
    # Current replaced control bytes are governed by their exact fresh checksum manifest, not previous-run pins.
    control_paths=set()
    for line in (Q/'CONTROL-SHA256SUMS').read_text().splitlines():
        digest,relative=line.split('  ',1);parts=pathlib.PurePosixPath(relative);assert not parts.is_absolute()and'..'not in parts.parts and relative not in control_paths;control_paths.add(relative);target=Q/relative;assert target.is_file()and not target.is_symlink()and H(target.read_bytes())==digest
    actual_modes={line.split('\t',1)[1]:line.split()[0]for line in subprocess.check_output(['git','ls-files','-s'],cwd=repo,text=True).splitlines()};expected_modes=json.loads((Q/'CONTROL-MODES.json').read_text());assert all(actual_modes['.ved-build/install-inventory/'+p]==mode for p,mode in expected_modes.items())
    assert control_paths=={str(f.relative_to(Q))for f in Q.rglob('*')if f.is_file()}-{'CONTROL-SHA256SUMS'}
    assert current_index_modes['.github/workflows/private-ved-asr-build.yml']=='100644'
    assert H((repo/'.github/workflows/private-ved-asr-build.yml').read_bytes())==H((Q/'workflow.yml').read_bytes())
    actual=set(subprocess.check_output(['git','ls-files','-z'],cwd=repo).decode().rstrip('\0').split('\0'))
    expected={row['path']for row in custody if not row['path'].startswith('.ved-build/install-inventory/')}|{str(f.relative_to(repo))for f in Q.rglob('*')if f.is_file()};assert actual==expected,{'missing':sorted(expected-actual),'extra':sorted(actual-expected)}
    report['repositoryFilesVerified']=len(actual);report['preparedFromCommit']='f1d83549268e42ef1a444dbc8e2a20273892bd4a';report['currentControlFilesVerified']=len(control_paths);save()
    pins=json.loads((Q/'pins.json').read_text())
    # Safely unpack only supplied source data. No extracted path escapes or special entries.
    with tarfile.open(Q/'runtime-npm10-source.tgz','r:gz')as tar:
        for m in tar.getmembers():
            assert not pathlib.PurePosixPath(m.name).is_absolute()and'..'not in pathlib.PurePosixPath(m.name).parts
            assert m.isdir()or m.isfile(),('special source archive entry prohibited',m.name)
            if m.isfile():
                dest=T/m.name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(tar.extractfile(m).read());dest.chmod(0o755 if m.mode&0o111 else 0o644)
    npm=T/'npm';assert {str(p.relative_to(npm))for p in npm.rglob('*')if p.is_file()}=={r['path']for r in pins['npmSource']}
    for r in pins['npmSource']:assert H((npm/r['path']).read_bytes())==r['sha256']
    for row in json.loads((Q/'runtime-mode-pins.json').read_text()):assert (T/row['path']).stat().st_mode&0o777==row['mode']
    report['npmModuleFilesVerified']=len(pins['npmSource']);save()
    seed=T/'seed-content';command(['/usr/bin/python3','-B',str(Q/'prefetch.py'),str(seed),str(O/'prefetch-receipt.json')],'authenticated-data-prefetch',200)
    prefetch=json.loads((O/'prefetch-receipt.json').read_text());assert prefetch['status']=='ALL_LOCK_TARBALLS_AUTHENTICATED_NO_HOOKS_EXECUTED';report['prefetchSummary']={'files':len(prefetch['rows']),'bytes':prefetch['totalDownloadedBytes']};save()
    # Inspect locally first; the Docker daemon may pull this one exact base digest, separate from data-only registry prefetch.
    probe=subprocess.run(['docker','image','inspect',image],capture_output=True,text=True,timeout=10)
    if probe.returncode:
        report['basePullRequired']=True;save();command(['docker','pull','--platform','linux/amd64',image],'exact-base-pull',75)
    else:report['basePullRequired']=False
    inspect=json.loads(subprocess.check_output(['docker','image','inspect',image],timeout=10))[0];assert inspect['Architecture']=='amd64'and inspect['Os']=='linux';assert any(x.split('@')[-1]==image.split('@')[-1]for x in inspect.get('RepoDigests',[]));report['baseImage']=inspect;save()
    args=['docker', 'create', '--pull', 'never', '--platform', 'linux/amd64', '--name', name, '--label', label, '--memory', '4g', '--memory-swap', '4g', '--cpus', '2', '--pids-limit', '256', '--network', 'none', '--read-only', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true', '--log-driver', 'none', '--ulimit', 'fsize=268435456:268435456', '--ulimit', 'nofile=1024:1024', '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777', '--tmpfs', '/home/validator:rw,nosuid,nodev,size=16777216,uid=1000,gid=1000,mode=0700', '--tmpfs', '/case/cache:rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700', '--tmpfs', '/work:rw,nosuid,nodev,exec,size=3221225472,uid=1000,gid=1000,mode=0700', '--mount', 'type=bind,src='+str(Q)+',dst=/case/input,readonly', '--mount', 'type=bind,src='+str(npm)+',dst=/case/npm,readonly', '--mount', 'type=bind,src='+str(E)+',dst=/case/output', '--mount', 'type=bind,src='+str(seed)+',dst=/case/cache/_cacache/content-v2,readonly', '--mount', 'type=bind,src='+str(O/'prefetch-receipt.json')+',dst=/case/prefetch-receipt.json,readonly', '--workdir', '/work', '--env', 'PATH=/case/input/bin:/usr/local/bin:/usr/bin:/bin', '--env', 'HOME=/home/validator', '--env', 'TMPDIR=/tmp', '--env', 'LANG=C', '--env', 'LC_ALL=C', '--env', 'TZ=UTC', '--env', 'npm_config_cache=/case/cache', '--env', 'npm_config_offline=true', '--env', 'npm_config_ignore_scripts=false', '--env', 'npm_config_userconfig=/case/input/config/user.npmrc', '--env', 'npm_config_globalconfig=/case/input/config/global.npmrc', '--env', 'npm_config_registry=https://registry.npmjs.org/', '--env', 'npm_config_fetch_retries=0', '--env', 'npm_config_fetch_timeout=30000', '--env', 'npm_config_audit=false', '--env', 'npm_config_fund=false', '--env', 'ONNXRUNTIME_NODE_INSTALL_CUDA=skip', '--entrypoint', 'node', image, '--max-old-space-size=1024', '/case/input/install-and-inventory.cjs']
    created=command(args,'container-create',10);owned=created.read_text().strip();assert len(owned)==64
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];h=state['HostConfig'];assert state['Image']==inspect['Id']and state['Name']=='/'+name and state['Config']['Labels'].get('instinct.ved-candidate-install')==nonce
    assert h['Memory']==4294967296 and h['MemorySwap']==4294967296 and h['PidsLimit']==256 and h['NanoCpus']==2000000000 and h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and not h.get('PortBindings')and h['CapDrop']==['ALL']and state['Config']['User']=='1000:1000'and not h['PidMode']and not h['IpcMode']=='host'
    expected={('/case/input',str(Q),False),('/case/npm',str(npm),False),('/case/output',str(E),True),('/case/cache/_cacache/content-v2',str(seed),False),('/case/prefetch-receipt.json',str(O/'prefetch-receipt.json'),False)};assert {(m['Destination'],m['Source'],m['RW'])for m in state['Mounts']if m['Type']=='bind'}==expected
    assert h['LogConfig']['Type']=='none'and h['SecurityOpt']==['no-new-privileges=true'];assert {(u['Name'],u['Soft'],u['Hard'])for u in h['Ulimits']}=={('fsize',268435456,268435456),('nofile',1024,1024)}
    assert state['Config']['Entrypoint']==['node']and state['Config']['Cmd']==['--max-old-space-size=1024','/case/input/install-and-inventory.cjs']
    expected_env={'PATH': '/case/input/bin:/usr/local/bin:/usr/bin:/bin', 'HOME': '/home/validator', 'TMPDIR': '/tmp', 'LANG': 'C', 'LC_ALL': 'C', 'TZ': 'UTC', 'npm_config_cache': '/case/cache', 'npm_config_offline': 'true', 'npm_config_ignore_scripts': 'false', 'npm_config_userconfig': '/case/input/config/user.npmrc', 'npm_config_globalconfig': '/case/input/config/global.npmrc', 'npm_config_registry': 'https://registry.npmjs.org/', 'npm_config_fetch_retries': '0', 'npm_config_fetch_timeout': '30000', 'npm_config_audit': 'false', 'npm_config_fund': 'false', 'ONNXRUNTIME_NODE_INSTALL_CUDA': 'skip'}
    actual_env=dict(x.split('=',1)for x in state['Config']['Env']);assert set(actual_env)==set(expected_env)|{'NODE_VERSION','YARN_VERSION'};assert all(actual_env[k]==v for k,v in expected_env.items())
    assert h['Tmpfs']=={'/tmp': 'rw,nosuid,nodev,size=67108864,mode=1777', '/home/validator': 'rw,nosuid,nodev,size=16777216,uid=1000,gid=1000,mode=0700', '/case/cache': 'rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700', '/work': 'rw,nosuid,nodev,exec,size=3221225472,uid=1000,gid=1000,mode=0700'}
    report['containerInspect']=state;save();command(['docker','start','--attach',owned],'normal-install-inventory',540,require_success=False)
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];assert state['Id']==owned and state['Name']=='/'+name and state['Config']['Labels'].get('instinct.ved-candidate-install')==nonce and state['Config']['Image']==image;report['terminalInspect']=state;report['terminal']=state['State'];save();assert report['commands'][-1]['exit']==0 and report['commands'][-1]['guard']is None and not state['State']['Running']and not state['State']['OOMKilled']and state['State']['ExitCode']==0
    result=json.loads((E/'inventory.json').read_text());assert result['status']=='NORMAL_INSTALL_INVENTORY_CAPTURED_PENDING_INDEPENDENT_DELTA_REVIEW'and result['sourceBefore']==result['sourceAfter']and not result['blockedNestedFallbacks'];report['status']='NORMAL_INSTALL_INVENTORY_PENDING_INDEPENDENT_DELTA_REVIEW'
except BaseException as error:
    report['status']='BLOCKED_NOT_COMPILER_OR_ADOPTION_ADMISSION';report['failure']={'name':type(error).__name__,'message':str(error)}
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
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];assert z['Name']=='/'+name and z['Config']['Labels'].get('instinct.ved-candidate-install')==nonce and z['Config']['Image']==image
            if z['State']['Running']:cleanup_run(['docker','stop','--time','5',cid])
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];assert z['Id']==cid and z['Name']=='/'+name and z['Config']['Labels'].get('instinct.ved-candidate-install')==nonce and z['Config']['Image']==image;report['cleanup'].append({'container':cid,'terminal':z['State']});save();assert not z['State']['Running'];cleanup_run(['docker','rm','--volumes',cid])
        assert not cleanup_read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().strip();report['exactNonceContainersAbsent']=True
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['cleanupFailure']={'name':type(error).__name__,'message':str(error)}
    try:
        st=T.lstat();assert {'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'mode':st.st_mode&0o777}==owner['tempIdentity'];assert not T.is_symlink();shutil.rmtree(T);report['disposableSourceRemoved']=not T.exists()
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['sourceCleanupFailure']={'name':type(error).__name__,'message':str(error)}
    report['wallSeconds']=time.monotonic()-start
    pins=[]
    for f in sorted(O.rglob('*')):
        if f.is_file()and not f.is_symlink()and f.name not in ['receipt.json','evidence-pins.json']:pins.append({'path':str(f.relative_to(O)),'bytes':f.stat().st_size,'sha256':H(f.read_bytes())})
    (O/'evidence-pins.json').write_text(json.dumps(pins,indent=2));save()
raise SystemExit(0 if report['status']=='NORMAL_INSTALL_INVENTORY_PENDING_INDEPENDENT_DELTA_REVIEW'else 1)
