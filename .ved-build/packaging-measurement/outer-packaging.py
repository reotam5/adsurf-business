#!/usr/bin/env python3
# SOURCE PREPARATION ONLY. No dispatch authority.
import pathlib,subprocess,json,hashlib,os,time,signal,secrets,tarfile,shutil,runpy
os.umask(0o022) # Process-local deterministic modes, no host policy change.
P=pathlib.Path(__file__).resolve().parent
Q=pathlib.Path(os.environ['VED_ACCEPTED_SOURCE_DIR']).resolve()
assert hashlib.sha256((Q/'CONTROL-SHA256SUMS').read_bytes()).hexdigest()=='e0683e2e47e9d98ea77ec765a5eaa3bb53b40441d04556f134af8706c7f71ba7'
for row in json.loads((P/'SOURCE-PINS.json').read_text()):
    f=P/row['path'];assert f.stat().st_mode&0o777==row['mode'];assert f.is_file()and not f.is_symlink()and len(f.read_bytes())==row['bytes']and hashlib.sha256(f.read_bytes()).hexdigest()==row['sha256']
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-candidate-compiler-evidence';O.mkdir(mode=0o755)
E=O/'container-output';E.mkdir(mode=0o733);os.chmod(E,0o733)
T=pathlib.Path(os.environ['RUNNER_TEMP'])/('ved-candidate-compiler-input-'+secrets.token_hex(8));T.mkdir(mode=0o700)
image='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'
nonce=secrets.token_hex(8);label='instinct.ved-candidate-compiler='+nonce;name='ved-candidate-compiler-'+nonce;owned=None;start=time.monotonic();deadline=start+1200
active_process=None;watcher=None;cleaning=False;cancel_signal=None;phase_host_deadline=None
class ControlledCancellation(BaseException):pass
def on_signal(signum,frame):
    global cancel_signal
    cancel_signal=signum
    if not cleaning:raise ControlledCancellation('owned validation cancelled by signal '+str(signum))
signal.signal(signal.SIGTERM,on_signal);signal.signal(signal.SIGINT,on_signal)
# Durable owner record precedes any Docker acquisition/pull/create.
assert T.is_dir()and not T.is_symlink()and T.stat().st_uid==os.geteuid()and T.stat().st_mode&0o777==0o700
temp_stat=T.lstat();temp_identity={'device':temp_stat.st_dev,'inode':temp_stat.st_ino,'uid':temp_stat.st_uid,'mode':temp_stat.st_mode&0o777}
owner={'tempIdentityWithGid':dict(temp_identity,gid=temp_stat.st_gid),'nonce':nonce,'name':name,'image':image,'commit':os.environ['GITHUB_SHA'],'sourceDirName':T.name,'tempIdentity':temp_identity}
with (O/'owner.json').open('w')as owner_file:
    owner_file.write(json.dumps(owner,indent=2));owner_file.flush();os.fsync(owner_file.fileno())
owner_dir_fd=os.open(O,os.O_DIRECTORY);os.fsync(owner_dir_fd);os.close(owner_dir_fd)
report={'status':'PREPARATION_NOT_EXECUTED_UNTIL_ADMISSION','nonce':nonce,'imageReference':image,'commit':os.environ['GITHUB_SHA'],'commands':[],'cleanup':[]}
def H(b):return hashlib.sha256(b).hexdigest()
def save():(O/'receipt.json').write_text(json.dumps(report,indent=2))
def outputs():return sum(p.stat().st_size for p in O.rglob('*')if p.is_file()and not p.is_symlink())
stage_controls=runpy.run_path(str(P/'durable-stage.py'))
def stage_identity_check():
    assert stage_controls['ident'](T.lstat())==owner['tempIdentityWithGid']and not T.is_symlink()
    assert stage_controls['ident'](durable_stage.lstat())==owner['durableStage']['identity']and not durable_stage.is_symlink()
mount_inspection_sequence=0
def retain_compiler_inspection(filename,inspection):
    with (O/filename).open('x')as f:f.write(json.dumps(inspection,indent=2));f.flush();os.fsync(f.fileno())
def stage_mounts_check(cid):
    global mount_inspection_sequence
    stage_identity_check();z=json.loads(subprocess.check_output(['docker','inspect',cid],timeout=min(3,max(.01,deadline-time.monotonic()))))[0]
    mount_inspection_sequence+=1;retain_compiler_inspection('compiler-inspect-check-'+str(mount_inspection_sequence).zfill(2)+'.json',z)
    assert z['Id']==cid and z['Name']=='/'+name+'-compiler'and z['Image']==cs['Image']and z['Config']['Image']==image and z['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce
    for field in ['Memory','MemorySwap','NanoCpus','PidsLimit','NetworkMode','ReadonlyRootfs','Privileged','CapDrop','SecurityOpt','Tmpfs','Ulimits','LogConfig','PortBindings','PidMode','IpcMode','GroupAdd']:assert z['HostConfig'].get(field)==cs['HostConfig'].get(field),'frozen config drift '+field
    for field in ['User','Env','Entrypoint','Cmd']:assert z['Config'][field]==cs['Config'][field],'frozen process config drift '+field
    runpy.run_path(str(P/'mount-records.py'))['require_exact_mounts'](cs['Mounts'],z['Mounts'])
    binds=[m for m in z['Mounts']if m['Type']=='bind'];m=next(m for m in binds if m['Destination']=='/work/compiler-product');assert m['Source']==str(durable_stage)and m['RW']and m['Propagation']=='rprivate';assert not any(m['Destination'].startswith('/work/compiler-product/')for m in z['Mounts'])
    ids=subprocess.check_output(['docker','ps','-aq','--no-trunc'],timeout=min(3,max(.01,deadline-time.monotonic()))).decode().split();assert len(ids)<=50
    for other in ids:
        if other==cid:continue
        other_state=json.loads(subprocess.check_output(['docker','inspect',other],timeout=min(3,max(.01,deadline-time.monotonic()))))[0]
        for m in other_state['Mounts']:
            if m['Type']=='bind':
                source=pathlib.Path(m['Source']);assert not(source==durable_stage or source in durable_stage.parents or durable_stage in source.parents),'other container stage bind alias'
    return z
def command(argv,key,seconds,require_success=True):
    global active_process
    global phase_host_deadline
    limit=min(seconds,max(0,deadline-time.monotonic()));assert limit>0
    if key=='compiler-measurement'and phase_host_deadline is None:phase_host_deadline=time.monotonic()+510
    out=O/(key+'.stdout');err=O/(key+'.stderr');began=time.monotonic();stop=None
    with out.open('wb')as a,err.open('wb')as b:
        p=subprocess.Popen(argv,stdout=a,stderr=b,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','HOME':str(T)})
        active_process=p
        while p.poll()is None:
            if time.monotonic()-began>limit or outputs()>192*1024**2:
                stop='WALL_OR_OWN_OUTPUT_CAP';os.killpg(p.pid,signal.SIGTERM)
                try:p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(p.pid,signal.SIGKILL);left=min(deadline,began+limit)-time.monotonic()
                    if left>0:p.wait(timeout=min(1,left))
                    if p.poll()is None:raise TimeoutError('owned CLI reap unverified within original command budget')
                break
            if key=='compiler-measurement':
                assert watcher is not None and watcher.poll()is None and not (O/'stage-storage-failure.json').exists(),'independent storage watchdog failed/latch'
            if key=='compiler-measurement'and(E/'compiler/terminal-source-ready.json').exists()and not report.get('forcedTerminal'):
                stage_mounts_check(owned)
                subprocess.run(['docker','pause',owned],check=True,timeout=10)
                paused=stage_mounts_check(owned);assert paused['Id']==owned and paused['State']['Paused'] and paused['State']['Running'];report['frozenWriterInspect']=paused;save()
                host=runpy.run_path(str(P/'host-terminal-source.py'))['capture'](owned,T,E,P,min(deadline,phase_host_deadline),snapshot,npm)
                report['hostStagedSourceStatus']=host['status'];still=stage_mounts_check(owned);assert still['State']['Running']and still['State']['Paused']and not still['State']['OOMKilled'];report['forcedTerminal']={'status':'PAUSED_DIRECT_BOUND_ACTUAL_TREE_THEN_FORCE_REMOVED_NEVER_RESUMED','container':owned,'normalCompilerExitClaimed':False};save()
                subprocess.run(['docker','rm','--force','--volumes',owned],check=True,timeout=10)
                assert not subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','id='+owned],timeout=10).decode().strip();report['forcedTerminal']['exactContainerAbsent']=True;assert not subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=min(3,max(.01,phase_host_deadline-time.monotonic()))).strip();report['forcedTerminal']['exactBuildNonceAbsentBeforePostCheckpoint']=True;save()
                post=stage_controls['measure'](durable_stage,owner['durableStage']['identity'],owner['durableStage']['links'],min(deadline,phase_host_deadline));pre=json.loads((E/'host-paused-complete-stage.json').read_text());assert post==pre,'complete paused/post-build-removal stage differs';(E/'host-postabsence-complete-stage.json').write_text(json.dumps(post,indent=2));report['completeFrozenPrePostCustody']={'status':'PAUSED_ACTUAL_BOUND_TREE_AND_POST_BUILD_REMOVAL_EXACT','vectorSHA256':post['vectorSHA256'],'neverResumed':True,'outputNotInputSnapshot':True};assert not (O/'stage-storage-failure.json').exists()and watcher.poll()is None,'storage latch prevents earned custody';assert not subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label='+label],timeout=min(3,max(.01,phase_host_deadline-time.monotonic()))).strip();owner['frozenCheckpointsMeasured']=True;owner['postAbsenceStageVectorSHA256']=post['vectorSHA256'];
                with (O/'owner.json').open('w')as owner_file:owner_file.write(json.dumps(owner,indent=2));owner_file.flush();os.fsync(owner_file.fileno())
                save()
            time.sleep(.25)
    active_process=None
    row={'argv':argv,'exit':p.returncode,'guard':stop,'wallSeconds':time.monotonic()-began,'stdoutSHA256':H(out.read_bytes()),'stderrSHA256':H(err.read_bytes())};report['commands'].append(row);save()
    if require_success:assert row['exit']==0 and stop is None,row
    return out
def file_hash(file):
    hasher=hashlib.sha256()
    with file.open('rb')as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):
            assert time.monotonic()<deadline;hasher.update(chunk)
    return hasher.hexdigest()
def identity(p):
    st=p.lstat();assert p.is_dir()and not p.is_symlink()and st.st_uid==os.geteuid();return {'path':str(p),'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'mode':st.st_mode&0o777}
def verify_snapshot(root,rows,links):
    actual_files=set();actual_links=set()
    for p in root.rglob('*'):
        assert time.monotonic()<deadline;relative=str(p.relative_to(root));st=p.lstat()
        if p.is_symlink():actual_links.add(relative)
        elif p.is_file():actual_files.add(relative);assert st.st_nlink==1
        else:assert p.is_dir()and st.st_uid==os.geteuid()and st.st_mode&0o777==0o755
    assert actual_files=={x['path']for x in rows}and actual_links=={x['path']for x in links}
    for x in rows:
        p=root/x['path'];st=p.lstat();assert st.st_size==x['bytes']and st.st_uid==1000 and st.st_mode&0o777==x['mode']and file_hash(p)==x['sha256']
    for x in links:
        p=root/x['path'];assert os.readlink(p)==x['target']and p.resolve().is_relative_to(root)and p.resolve()==root/x['realpath'].removeprefix('/work/product/')
try:
    report['status']='RUNNING_NORMAL_INSTALL_INVENTORY';save()
    # Single admission read, no host-resource polling. No host services modified.
    mem=pathlib.Path('/proc/meminfo').read_text();available=int(next(x.split()[1]for x in mem.splitlines()if x.startswith('MemAvailable:')))*1024;disk=shutil.disk_usage(O).free
    report['admission']={'availableMemoryBytes':available,'freeDiskBytes':disk,'requiredMemoryBytes':5*1024**3,'requiredDiskBytes':8*1024**3};save();assert available>=5*1024**3 and disk>=8*1024**3
    repo=Q.parents[1];assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo,text=True).strip()==os.environ['GITHUB_SHA'];assert not subprocess.check_output(['git','status','--porcelain'],cwd=repo,text=True).strip()
    custody=json.loads((Q/'repository-reference.json').read_text())
    indexed_modes={x.split('\t',1)[1]:x.split()[0]for x in subprocess.check_output(['git','ls-files','-s'],cwd=repo,text=True).splitlines()}
    for row in custody:
        if row['path']=='.github/workflows/private-ved-asr-build.yml'or row['path'].startswith('.ved-build/compiler-measurement/'):continue
        f=repo/row['path'];assert not f.is_symlink()and f.is_file()and H(f.read_bytes())==row['sha256']and indexed_modes[row['path']]==row['gitMode'],row['path']
    # Current replaced control bytes are governed by their exact fresh checksum manifest, not previous-run pins.
    control_paths=set()
    for line in (Q/'CONTROL-SHA256SUMS').read_text().splitlines():
        digest,relative=line.split('  ',1);parts=pathlib.PurePosixPath(relative);assert not parts.is_absolute()and'..'not in parts.parts and relative not in control_paths;control_paths.add(relative);target=Q/relative;assert target.is_file()and not target.is_symlink()and H(target.read_bytes())==digest
    assert all(indexed_modes['.ved-build/compiler-measurement/'+p]==mode for p,mode in json.loads((Q/'CONTROL-MODES.json').read_text()).items())
    assert control_paths=={str(f.relative_to(Q))for f in Q.rglob('*')if f.is_file()}-{'CONTROL-SHA256SUMS'}
    assert P==repo/'.ved-build/packaging-measurement';assert H((repo/'.github/workflows/private-ved-asr-build.yml').read_bytes())==H((P/'workflow.yml').read_bytes())
    actual=set(subprocess.check_output(['git','ls-files','-z'],cwd=repo).decode().rstrip('\0').split('\0'))
    expected={row['path']for row in custody if not row['path'].startswith('.ved-build/compiler-measurement/')}|{str(f.relative_to(repo))for f in Q.rglob('*')if f.is_file()};expected|={str(f.relative_to(repo))for f in P.rglob('*')if f.is_file()};assert actual==expected,{'missing':sorted(expected-actual),'extra':sorted(actual-expected)}
    report['repositoryFilesVerified']=len(actual);report['preparedFromCommit']='4b4716ca532ed2c501cfdc6b0b56ccfb1345ed0b';report['currentControlFilesVerified']=len(control_paths);save()
    flat=T/'snapshot-flat';flat.mkdir(mode=0o733);os.chmod(flat,0o733)
    snapshot=T/'runtime-snapshot';snapshot.mkdir(mode=0o755)
    product_source=T/'product-source';product_source.mkdir()
    for row in json.loads((Q/'compiler/repository-product-source-vector.json').read_text()):
        relative=pathlib.PurePosixPath(row['path']);assert not relative.is_absolute()and'..'not in relative.parts
        source=repo/row['path'];assert source.is_file()and not source.is_symlink()and H(source.read_bytes())==row['sha256'];target=product_source/row['path'];target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(source.read_bytes());target.chmod(0o644)
    for relative in ['package.json','package-lock.json']:(product_source/relative).write_bytes((Q/'stage'/relative).read_bytes())
    for relative in ['apps/api/src/types/bun-sqlite.d.ts','apps/web/src/types/bun-sqlite.d.ts']:
        target=product_source/relative;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes((Q/'repair/proposed-product-delta'/relative).read_bytes())
    source_rows=json.loads((Q/'compiler/image-source-vector.json').read_text());assert {str(p.relative_to(product_source))for p in product_source.rglob('*')if p.is_file()}=={x['path']for x in source_rows}
    for row in source_rows:assert H((product_source/row['path']).read_bytes())==row['sha256']
    report['compilerSourceFilesVerified']=len(source_rows);save()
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
    command(['/usr/bin/python3','-B',str(Q/'verify-contract-certificate.py'),str(T/'contract-certificate-intake'),str(O/'contract-result-verification.json')],'verify-accepted-contract-result',70)
    seed=T/'seed-content';command(['/usr/bin/python3','-B',str(Q/'prefetch.py'),str(seed),str(O/'prefetch-receipt.json')],'authenticated-data-prefetch',200)
    prefetch=json.loads((O/'prefetch-receipt.json').read_text());assert prefetch['status']=='ALL_LOCK_TARBALLS_AUTHENTICATED_NO_HOOKS_EXECUTED';report['prefetchSummary']={'files':len(prefetch['rows']),'bytes':prefetch['totalDownloadedBytes']};save()
    # Inspect locally first; the Docker daemon may pull this one exact base digest, separate from data-only registry prefetch.
    probe=subprocess.run(['docker','image','inspect',image],capture_output=True,text=True,timeout=10)
    if probe.returncode:
        report['basePullRequired']=True;save();command(['docker','pull','--platform','linux/amd64',image],'exact-base-pull',75)
    else:report['basePullRequired']=False
    inspect=json.loads(subprocess.check_output(['docker','image','inspect',image],timeout=10))[0];assert inspect['Architecture']=='amd64'and inspect['Os']=='linux';assert any(x.split('@')[-1]==image.split('@')[-1]for x in inspect.get('RepoDigests',[]));report['baseImage']=inspect;save()
    args=['docker', 'create', '--pull', 'never', '--platform', 'linux/amd64', '--name', name+'-install', '--label', label, '--memory', '4g', '--memory-swap', '4g', '--cpus', '2', '--pids-limit', '256', '--network', 'none', '--read-only', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true', '--log-driver', 'none', '--ulimit', 'fsize=268435456:268435456', '--ulimit', 'nofile=1024:1024', '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777', '--tmpfs', '/home/validator:rw,nosuid,nodev,size=16777216,uid=1000,gid=1000,mode=0700', '--tmpfs', '/case/cache:rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700', '--tmpfs', '/work:rw,nosuid,nodev,exec,size=3221225472,uid=1000,gid=1000,mode=0700', '--mount', 'type=bind,src='+str(Q)+',dst=/case/input,readonly', '--mount', 'type=bind,src='+str(flat)+',dst=/case/snapshot-flat', '--mount', 'type=bind,src='+str(npm)+',dst=/case/npm,readonly', '--mount', 'type=bind,src='+str(E)+',dst=/case/output', '--mount', 'type=bind,src='+str(seed)+',dst=/case/cache/_cacache/content-v2,readonly', '--mount', 'type=bind,src='+str(O/'prefetch-receipt.json')+',dst=/case/prefetch-receipt.json,readonly', '--workdir', '/work', '--env', 'PATH=/case/input/bin:/usr/local/bin:/usr/bin:/bin', '--env', 'HOME=/home/validator', '--env', 'TMPDIR=/tmp', '--env', 'LANG=C', '--env', 'LC_ALL=C', '--env', 'TZ=UTC', '--env', 'npm_config_cache=/case/cache', '--env', 'npm_config_offline=true', '--env', 'npm_config_ignore_scripts=false', '--env', 'npm_config_userconfig=/case/input/config/user.npmrc', '--env', 'npm_config_globalconfig=/case/input/config/global.npmrc', '--env', 'npm_config_registry=https://registry.npmjs.org/', '--env', 'npm_config_fetch_retries=0', '--env', 'npm_config_fetch_timeout=30000', '--env', 'npm_config_audit=false', '--env', 'npm_config_fund=false', '--env', 'ONNXRUNTIME_NODE_INSTALL_CUDA=skip', '--entrypoint', 'node', image, '--max-old-space-size=1024', '/case/input/install-and-inventory.cjs']
    created=command(args,'container-create',10);owned=created.read_text().strip();assert len(owned)==64
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];h=state['HostConfig'];assert state['Image']==inspect['Id']and state['Name']=='/'+name+'-install' and state['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce
    assert h['Memory']==4294967296 and h['MemorySwap']==4294967296 and h['PidsLimit']==256 and h['NanoCpus']==2000000000 and h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and not h.get('PortBindings')and h['CapDrop']==['ALL']and state['Config']['User']=='1000:1000'and not h['PidMode']and not h['IpcMode']=='host'
    expected={('/case/snapshot-flat',str(flat),True),('/case/input',str(Q),False),('/case/npm',str(npm),False),('/case/output',str(E),True),('/case/cache/_cacache/content-v2',str(seed),False),('/case/prefetch-receipt.json',str(O/'prefetch-receipt.json'),False)};assert {(m['Destination'],m['Source'],m['RW'])for m in state['Mounts']if m['Type']=='bind'}==expected
    assert h['LogConfig']['Type']=='none'and h['SecurityOpt']==['no-new-privileges=true'];assert {(u['Name'],u['Soft'],u['Hard'])for u in h['Ulimits']}=={('fsize',268435456,268435456),('nofile',1024,1024)}
    assert state['Config']['Entrypoint']==['node']and state['Config']['Cmd']==['--max-old-space-size=1024','/case/input/install-and-inventory.cjs']
    expected_env={'PATH': '/case/input/bin:/usr/local/bin:/usr/bin:/bin', 'HOME': '/home/validator', 'TMPDIR': '/tmp', 'LANG': 'C', 'LC_ALL': 'C', 'TZ': 'UTC', 'npm_config_cache': '/case/cache', 'npm_config_offline': 'true', 'npm_config_ignore_scripts': 'false', 'npm_config_userconfig': '/case/input/config/user.npmrc', 'npm_config_globalconfig': '/case/input/config/global.npmrc', 'npm_config_registry': 'https://registry.npmjs.org/', 'npm_config_fetch_retries': '0', 'npm_config_fetch_timeout': '30000', 'npm_config_audit': 'false', 'npm_config_fund': 'false', 'ONNXRUNTIME_NODE_INSTALL_CUDA': 'skip'}
    actual_env=dict(x.split('=',1)for x in state['Config']['Env']);assert set(actual_env)==set(expected_env)|{'NODE_VERSION','YARN_VERSION'};assert all(actual_env[k]==v for k,v in expected_env.items())
    assert h['Tmpfs']=={'/tmp': 'rw,nosuid,nodev,size=67108864,mode=1777', '/home/validator': 'rw,nosuid,nodev,size=16777216,uid=1000,gid=1000,mode=0700', '/case/cache': 'rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700', '/work': 'rw,nosuid,nodev,exec,size=3221225472,uid=1000,gid=1000,mode=0700'}
    report['containerInspect']=state;save();command(['docker','start','--attach',owned],'normal-install-inventory',540,require_success=False)
    state=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];report['terminalInspect']=state;report['terminal']=state['State'];save();assert state['Id']==owned and report['commands'][-1]['exit']==0 and report['commands'][-1]['guard']is None and not state['State']['Running']and not state['State']['OOMKilled']and state['State']['ExitCode']==0
    result=json.loads((E/'inventory.json').read_text());assert result['status']=='NORMAL_INSTALL_INVENTORY_CAPTURED_PENDING_INDEPENDENT_DELTA_REVIEW'and result['sourceBefore']==result['sourceAfter']and not result['blockedNestedFallbacks']and result['acceptedInstallVectorGate']=='EXACT_SELECTED_RUNTIME_NATIVE_LINK_PACKAGE_HOOK_HIDDENLOCK_MATCH'
    report['installTerminal']=state['State'];report['installContainer']=owned;save()
    # Remove installer BEFORE snapshot reconstruction and compiler acquisition. Only exact owned phase container.
    command(['docker','rm','--volumes',owned],'remove-install-container',10);assert not subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','name=^/'+name+'-install$'],timeout=10).decode().strip();report['installContainerAbsentBeforeCompiler']=True;owned=None;save()
    source_rows=json.loads((Q/'compiler/snapshot-regular-files.json').read_text());accepted=json.loads((Q/'compiler/accepted-install-reference.json').read_text());assert sum(x['bytes']for x in source_rows)<=1536*1024**2 and all(x['bytes']<=256*1024**2 for x in source_rows)and len({x['path']for x in source_rows})==len(source_rows);assert len(source_rows)==78607 and len(accepted['symlinks'])==83 and sum(x['bytes']for x in source_rows)==1284786569
    assert len(list(flat.iterdir()))==len(source_rows) and all(p.is_file()and not p.is_symlink()for p in flat.iterdir())
    # Constant approved ordinal filenames. No package input supplies an extraction path or shell argument.
    for index,row in enumerate(source_rows):
        assert time.monotonic()<deadline;relative=pathlib.PurePosixPath(row['path']);assert not relative.is_absolute()and'..'not in relative.parts
        source=flat/(str(index).zfill(6)+'.blob');st=source.lstat();assert source.is_file()and not source.is_symlink()and st.st_nlink==1 and st.st_size==row['bytes']and st.st_mode&0o777==row['mode']and st.st_uid==1000
        assert file_hash(source)==row['sha256'];target=snapshot/row['path'];target.parent.mkdir(parents=True,exist_ok=True);assert not target.exists();source.rename(target)
    flat.rmdir()
    for row in accepted['symlinks']:
        relative=pathlib.PurePosixPath(row['path']);target=pathlib.PurePosixPath(row['target']);assert not relative.is_absolute()and'..'not in relative.parts and not target.is_absolute()
        link=snapshot/row['path'];link.parent.mkdir(parents=True,exist_ok=True);assert not link.exists()and not link.is_symlink();resolved=(link.parent/row['target']).resolve();assert resolved.is_relative_to(snapshot)and resolved==snapshot/row['realpath'].removeprefix('/work/product/')and resolved.exists();link.symlink_to(row['target'])
    verify_snapshot(snapshot,source_rows,accepted['symlinks']);snapshot_id=identity(snapshot);report['snapshot']={'status':'EXACT_FILES_MODES_HASHES_CONTAINED_LINKS_VERIFIED','identity':snapshot_id,'regularFiles':len(source_rows),'symlinks':83,'bytes':1284786569,'flatAbsent':not flat.exists(),'storage':'same-filesystem ordinal renames, no second data copy; host directories runner-owned under exclusive temporary parent','expectedHeadroomNotMeasuredMemory':True};save()
    # Fresh durable actual-root ledger before compiler acquisition; no installer receives this bind.
    host_identity={'uid':os.geteuid(),'gid':os.getegid(),'supplementaryGroups':os.getgroups()}
    assert host_identity['uid']==host_identity['gid']==1001
    report['hostIdentity']=host_identity;owner['hostIdentity']=host_identity
    durable_stage=T/'durable-actual-build-root';durable_stage.mkdir(mode=0o757);os.chmod(durable_stage,0o757);assert not list(durable_stage.iterdir())
    links={}
    for prefix in ['node_modules','apps/web/node_modules','packages/opencut-core/node_modules']:
        for dep in sorted((snapshot/prefix).iterdir()):
            if dep.name=='.tmp':continue
            links[prefix+'/'+dep.name]='/work/compiler-product/packages/opencut-core'if dep.name=='opencut-core'else'/work/product/'+prefix+'/'+dep.name
    owner['durableStage']={'name':durable_stage.name,'identity':stage_controls['ident'](durable_stage.lstat()),'links':links,'containerDestination':'/work/compiler-product','propagation':'rprivate','initialMode':0o757,'buildUID':1000,'buildGID':1000,'buildGroups':[1000]}
    assert owner['durableStage']['identity']['gid']not in [1000]
    with (O/'owner.json').open('w')as f:f.write(json.dumps(owner,indent=2));f.flush();os.fsync(f.fileno())
    binding=T/'stage-binding.json';binding.write_text(json.dumps(owner['durableStage'],indent=2));binding.chmod(0o644)
    with binding.open('rb')as f:os.fsync(f.fileno())
    for directory in [T,O]:
        fd=os.open(directory,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
    stage_identity_check()
    args2=list(args);args2[args2.index(name+'-install')]=name+'-compiler'
    # Reuse security/resource/tmpfs/environment literals exactly, replacing phase binds and entrypoint command only.
    begin=args2.index('--mount');end=args2.index('--workdir');args2[begin:end]=['--mount','type=bind,src='+str(Q)+',dst=/case/input,readonly','--mount','type=bind,src='+str(snapshot)+',dst=/work/product,readonly','--mount','type=bind,src='+str(product_source)+',dst=/case/product-source,readonly','--mount','type=bind,src='+str(E)+',dst=/case/output','--mount','type=bind,src='+str(P)+',dst=/case/packaging,readonly','--mount','type=bind,src='+str(npm)+',dst=/case/npm,readonly','--mount','type=bind,src='+str(durable_stage)+',dst=/work/compiler-product,bind-propagation=rprivate','--mount','type=bind,src='+str(binding)+',dst=/case/stage-binding.json,readonly']
    args2[-2:]=['--max-old-space-size=3072','/case/packaging/packaging-entry.cjs']
    created=command(args2,'compiler-container-create',10);owned=created.read_text().strip();cs=json.loads(subprocess.check_output(['docker','inspect',owned],timeout=10))[0];retain_compiler_inspection('compiler-inspect-initial.json',cs);ch=cs['HostConfig'];assert cs['Name']=='/'+name+'-compiler'and cs['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce and cs['Image']==inspect['Id']
    for key in ['Memory','MemorySwap','NanoCpus','PidsLimit','NetworkMode','ReadonlyRootfs','Privileged','CapDrop','SecurityOpt','Tmpfs','Ulimits','LogConfig','PortBindings','PidMode','IpcMode']:assert ch[key]==h[key],key
    assert cs['Config']['User']=='1000:1000'and dict(x.split('=',1)for x in cs['Config']['Env'])==dict(x.split('=',1)for x in state['Config']['Env'])and cs['Config']['Entrypoint']==['node']and cs['Config']['Cmd']==['--max-old-space-size=3072','/case/packaging/packaging-entry.cjs']
    assert {(m['Destination'],m['Source'],m['RW'])for m in cs['Mounts']if m['Type']=='bind'}=={('/case/input',str(Q),False),('/work/product',str(snapshot),False),('/case/product-source',str(product_source),False),('/case/output',str(E),True),('/case/packaging',str(P),False),('/case/npm',str(npm),False),('/work/compiler-product',str(durable_stage),True),('/case/stage-binding.json',str(binding),False)}
    stage_mounts_check(owned)
    assert identity(snapshot)==snapshot_id;report['compilerInspect']=cs
    # Establish actual filesystem relationships/free bytes/inodes, not an isolated-disk assumption.
    docker_root=pathlib.Path(command(['docker','info','--format','{{.DockerRootDir}}'],'storage-docker-root',3).read_text().strip());assert docker_root.is_absolute()and docker_root.is_dir()
    storage={}
    for key,folder in [('stage',durable_stage),('evidence',O),('dockerData',docker_root)]:
        sv=os.statvfs(folder);storage[key]={'path':str(folder),'device':folder.stat().st_dev,'freeBytes':sv.f_bavail*sv.f_frsize,'freeInodes':sv.f_favail};assert storage[key]['freeBytes']>=2*1024**3 and storage[key]['freeInodes']>=65536
    assert storage['stage']['freeBytes']>=8*1024**3,'fresh prebuild8GiB headroom';report['storageFilesystems']={'observed':storage,'sameStageEvidenceDevice':storage['stage']['device']==storage['evidence']['device'],'sameStageDockerDevice':storage['stage']['device']==storage['dockerData']['device'],'otherHostWriters':'NOT_PROVEN_ABSENT_GLOBAL_FREE_BYTES_INODES_ARE_MONITORED','otherContainerStageAliases':'REJECTED_NOT_DISK_ISOLATION_PROOF'};owner['storageRoots']={key:a['path']for key,a in storage.items()}
    with (O/'owner.json').open('w')as f:f.write(json.dumps(owner,indent=2));f.flush();os.fsync(f.fileno())
    save()
    identity_gate={'Id':cs['Id'],'Name':cs['Name'],'ImageReference':cs['Config']['Image'],'nonce':cs['Config']['Labels'].get('instinct.ved-candidate-compiler')}
    with (O/'stage-watchdog-identity.json').open('x')as f:f.write(json.dumps(identity_gate));f.flush();os.fsync(f.fileno())
    phase_host_deadline=time.monotonic()+510
    watch_out=(O/'stage-watchdog.stdout').open('xb');watch_err=(O/'stage-watchdog.stderr').open('xb')
    watcher=subprocess.Popen(['/usr/bin/python3','-B',str(P/'stage-watchdog.py'),str(O),owned,str(min(deadline,phase_host_deadline))],env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','RUNNER_TEMP':os.environ['RUNNER_TEMP']},stdout=watch_out,stderr=watch_err)
    watch_out.close();watch_err.close();report['storageWatchdogPID']=watcher.pid;save()
    ready_until=min(deadline,phase_host_deadline,time.monotonic()+1.25)
    while True:
        assert watcher.poll()is None and not (O/'stage-storage-failure.json').exists(),'watchdog failed before writer start'
        try:watch_ready=json.loads((O/'stage-watchdog.json').read_text())
        except (FileNotFoundError,json.JSONDecodeError):watch_ready={}
        if watch_ready.get('status')=='WATCHING'and watch_ready.get('samples',0)>=1:break
        assert time.monotonic()<ready_until,'watchdog initial ready deadline';time.sleep(.025)
    command(['docker','start','--attach',owned],'compiler-measurement',540,require_success=False)
    (O/'stage-watchdog-stop').write_text('normal host stop after build absence and complete custody')
    watcher.wait(timeout=min(2,max(.01,min(deadline,phase_host_deadline)-time.monotonic())));assert watcher.returncode==0 and not (O/'stage-storage-failure.json').exists(),'storage latch overrides child/package success';report['storageWatchdog']=json.loads((O/'stage-watchdog.json').read_text());watcher=None
    deadline=min(deadline,phase_host_deadline)
    assert report['completeFrozenPrePostCustody']['status']=='PAUSED_ACTUAL_BOUND_TREE_AND_POST_BUILD_REMOVAL_EXACT';assert report['forcedTerminal']['exactContainerAbsent'];assert report['frozenWriterInspect']['State']['Paused']and not report['frozenWriterInspect']['State']['OOMKilled']
    phase=json.loads((E/'compiler/packaging-phase.json').read_text());assert phase['status']=='NORMAL_WEB_PACKAGE_CAPTURED_PENDING_INDEPENDENT_REVIEW'and not phase.get('failure')and not phase.get('containmentFailure');assert phase['snapshotBefore']==phase['snapshotFinally']and phase['snapshotFinallyEvidence']['status']=='FULL_READONLY_SNAPSHOT_EQUAL'and phase['snapshotFinallyEvidence']['withinOriginalDeadline'];assert phase['scope']=='NORMAL_WEB_PACKAGING_ONLY_AGAINST_ACCEPTED_CONTRACT_INPUTS'
    verify_snapshot(snapshot,source_rows,accepted['symlinks']);assert identity(snapshot)==snapshot_id
    report['snapshotTerminalEvidence']={'status':'FULL_FILES_HASHES_MODES_UID_SINGLELINK_CONTAINED_SYMLINKS_EQUAL','regularFiles':len(source_rows),'symlinks':len(accepted['symlinks']),'expectedManifestSHA256':H((Q/'compiler/snapshot-regular-files.json').read_bytes()),'terminal':'FORCE_REMOVED_FROM_VERIFIED_PAUSED_STATE_NOT_NORMAL_EXIT','withinOriginalDeadline':time.monotonic()<deadline}
    retained=json.loads((E/'host-assets-manifest.json').read_text());retainedroot=E/'compiler/web-asset-bytes';assert {str(f.relative_to(retainedroot))for f in retainedroot.rglob('*')if f.is_file()}=={a['path']for a in retained}
    for a in retained:
        f=retainedroot/a['path'];assert not f.is_symlink()and f.stat().st_size==a['bytes']and file_hash(f)==a['sha256']
    report['retainedAssetsVerifiedAfterContainerAbsence']=True
    report['snapshotVerifiedAfterCompiler']=True;owned=None
    package=json.loads((E/'compiler/packaging.json').read_text());assert len(package['commands'])==1 and package['commands'][0]['exit']==0 and package['commands'][0]['signal']is None and not package['commands'][0].get('error');assert package['nonGeneratedSourceFinallyEqual'];assert package['status']=='NORMAL_WEB_PACKAGE_CAPTURED_PENDING_STATIC_URL_AND_INDEPENDENT_REVIEW'and not package.get('failure');assert report['hostStagedSourceStatus']=='HOST_NON_GENERATED_SOURCE_EQUAL'
    report['buildReadClosure']='NOT_MEASURED_NO_RUNTIME_IMPORT_CLAIM';report['packagingStatus']=package['status'];report['status']='NORMAL_PACKAGE_CAPTURED_PAUSED_FORCED_TERMINAL_PENDING_INDEPENDENT_REVIEW';assert runpy.run_path(str(P/'custody-gate.py'))['require_clean_watchdog'](O,owner,0,report['storageWatchdog']);owner['frozenCustodyEarned']=True
    with (O/'owner.json').open('w')as f:f.write(json.dumps(owner,indent=2));f.flush();os.fsync(f.fileno())

except BaseException as error:
    report['status']='BLOCKED_NOT_COMPILER_OR_ADOPTION_ADMISSION';report['failure']={'name':type(error).__name__,'message':str(error)}
finally:
    # Repeated TERM/INT cannot re-enter cleanup. SIGKILL is covered by workflow fallback.
    cleaning=True;cleanup_deadline=time.monotonic()+45;owner['cleanupDeadlineMonotonic']=cleanup_deadline
    with (O/'owner.json').open('w')as f:f.write(json.dumps(owner,indent=2));f.flush();os.fsync(f.fileno())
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
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];assert z['Name']in ['/'+name+'-install','/'+name+'-compiler']and z['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce and z['Config']['Image']==image
            if z['State']['Paused']:
                report['cleanup'].append({'container':cid,'terminal':z['State'],'forcedRemovalFromPaused':True});save();cleanup_run(['docker','rm','--force','--volumes',cid]);continue
            if z['State']['Running']:cleanup_run(['docker','stop','--time','5',cid])
            z=json.loads(cleanup_read(['docker','inspect',cid]))[0];report['cleanup'].append({'container':cid,'terminal':z['State']});save();assert not z['State']['Running'];cleanup_run(['docker','rm','--volumes',cid])
        assert not cleanup_read(['docker','ps','-aq','--no-trunc','--filter','label='+label]).decode().strip();report['exactNonceContainersAbsent']=True
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['cleanupFailure']={'name':type(error).__name__,'message':str(error)}
    try:
        assert watcher is None or watcher.poll()is not None or report.get('exactNonceContainersAbsent'),'keep independent watchdog live until exact writer absence'
        if watcher is not None and watcher.poll()is None:
            (O/'stage-watchdog-stop').write_text('cleanup stop no success claim')
            try:watcher.wait(timeout=remaining(1))
            except subprocess.TimeoutExpired:watcher.terminate();watcher.wait(timeout=remaining(1))
        if watcher is not None and watcher.poll()is None:raise TimeoutError('watchdog reap unverified')
        if watcher is not None and watcher.returncode!=0:report['storageWatchdogFailure']=json.loads((O/'stage-watchdog.json').read_text())if (O/'stage-watchdog.json').exists()else{'status':'MISSING_WATCHDOG_RECEIPT'}
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['watchdogCleanupFailure']={'name':type(error).__name__,'message':str(error)}
    # Failure-independent equality measurement only after every exact nonce container is absent.
    # Original phase/outer deadline still applies; cleanup's 45s budget is not a measurement extension.
    if report.get('exactNonceContainersAbsent')and 'snapshot_id'in globals()and 'source_rows'in globals():
        try:
            if phase_host_deadline is not None:deadline=min(deadline,phase_host_deadline)
            deadline=min(deadline,cleanup_deadline-30) # reserve cleanup time, never extend original budget
            assert time.monotonic()<deadline,'original measurement deadline exhausted'
            verify_snapshot(snapshot,source_rows,accepted['symlinks']);assert identity(snapshot)==snapshot_id
            report['failureIndependentHostSnapshotEvidence']={'status':'FULL_HOST_READONLY_SNAPSHOT_EQUAL_AFTER_EXACT_NONCE_ABSENCE','regularFiles':len(source_rows),'symlinks':len(accepted['symlinks']),'manifestSHA256':H((Q/'compiler/snapshot-regular-files.json').read_bytes()),'withinOriginalDeadline':time.monotonic()<deadline,'frozenOutputCustodyClaimed':False}
        except BaseException as error:report['failureIndependentHostSnapshotEvidence']={'status':'UNVERIFIED_OR_FAILED','failure':{'name':type(error).__name__,'message':str(error)}}
        save()
    try:
        if owner.get('durableStage'):
            assert report.get('exactNonceContainersAbsent'),'build absence required before cleanup-only acquisition'
            report['stageCleanup']=runpy.run_path(str(P/'stage-cleanup-host.py'))['clean'](T,O,P,owner,cleanup_deadline);save()
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['stageCleanupFailure']={'name':type(error).__name__,'message':str(error)};save()
    try:
        assert not owner.get('durableStage')or not (T/owner['durableStage']['name']).exists(),'do not recursively delete uncleaned cross-UID stage'
        st=T.lstat();assert not T.is_symlink()and {'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'mode':st.st_mode&0o777}==owner['tempIdentity'];shutil.rmtree(T);report['disposableSourceRemoved']=not T.exists()
    except BaseException as error:report['status']='BLOCKED_CLEANUP';report['sourceCleanupFailure']={'name':type(error).__name__,'message':str(error)}
    report['wallSeconds']=time.monotonic()-start
    pins=[]
    for f in sorted(O.rglob('*')):
        if f.is_file()and not f.is_symlink()and f.name not in ['receipt.json','evidence-pins.json']:pins.append({'path':str(f.relative_to(O)),'bytes':f.stat().st_size,'sha256':H(f.read_bytes())})
    (O/'evidence-pins.json').write_text(json.dumps(pins,indent=2));save()
raise SystemExit(0 if report['status']=='NORMAL_PACKAGE_CAPTURED_PAUSED_FORCED_TERMINAL_PENDING_INDEPENDENT_REVIEW'else 1)
