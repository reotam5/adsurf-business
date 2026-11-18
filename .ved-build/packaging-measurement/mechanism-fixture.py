#!/usr/bin/env python3
# SOURCE-REVIEW-ONLY launcher. Requires distinct future admission, never launched by packaging workflow.
import pathlib,os,sys,time,secrets,json,subprocess,signal,hashlib,runpy,stat
P=pathlib.Path(__file__).resolve().parent
assert sys.argv[1:]==['--admitted-synthetic-only'],'separate finite diagnostic admission required'
assert os.geteuid()==os.getegid()==1001
os.umask(0o022)
for r in json.loads((P/'SOURCE-PINS.json').read_text()):
    p=P/r['path'];assert p.is_file()and not p.is_symlink()and p.stat().st_mode&511==r['mode']and p.stat().st_size==r['bytes']and hashlib.sha256(p.read_bytes()).hexdigest()==r['sha256']
IMAGE='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a'
RUNNER=pathlib.Path(os.environ['RUNNER_TEMP']);BASE=RUNNER/('ved-mechanism-'+secrets.token_hex(8));BASE.mkdir(mode=0o700)
started=time.monotonic();end=started+600;work_end=started+450;teardown=False;budget=runpy.run_path(str(P/'mechanism-budget.py'));report={'hostIdentity':{'uid':os.geteuid(),'gid':os.getegid(),'supplementaryGroups':os.getgroups()},'status':'RUNNING_SYNTHETIC_ONLY','deadline':end,'workDeadline':work_end,'reservedTeardownSeconds':150,'cases':[],'resources':[],'noRetry':True,'boundaryControls':'exact production helper predicate on bounded numeric fixtures, no deliberate residual trees','unsupportedNegatives':['foreign UID/device/nested mount replacements without extra capabilities']};ledger=BASE/'fixture-owner.json';current=None;watcher=None;old_temp=os.environ['RUNNER_TEMP'];controls=runpy.run_path(str(P/'durable-stage.py'));launched=0

def cancelled(signum,frame):raise InterruptedError('synthetic fixture cancellation '+str(signum))
signal.signal(signal.SIGTERM,cancelled);signal.signal(signal.SIGINT,cancelled)
def save():
    with ledger.open('w')as f:f.write(json.dumps(report,indent=2));f.flush();os.fsync(f.fileno())
    fd=os.open(BASE,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
def remaining(seconds=5):
    return budget['budget_left'](time.monotonic(),work_end,end,teardown,seconds)
def cli(args,key,accept=(0,),seconds=5):
    global launched
    assert all(isinstance(a,str)for a in args);out=BASE/(key+'.stdout');err=BASE/(key+'.stderr');x=None;began=time.monotonic();limit=began+remaining(seconds)
    row={'key':key,'argv':args,'started':began};report.setdefault('commands',[]).append(row);save()
    try:
        with out.open('xb')as a,err.open('xb')as b:
            x=subprocess.Popen(args,stdout=a,stderr=b,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'})
            while x.poll()is None:
                assert time.monotonic()<limit and out.stat().st_size<=65536 and err.stat().st_size<=65536,'fixture CLI deadline/stream bound';time.sleep(.025)
            row['exit']=x.returncode;assert x.returncode in accept and out.stat().st_size<=65536 and err.stat().st_size<=65536
        return out.read_text()
    except BaseException as e:
        row['failure']={'name':type(e).__name__,'message':str(e),'observedAt':time.monotonic(),'commandDeadline':limit};raise
    finally:
        if x is not None and x.poll()is None:
            row['killSignal']='SIGKILL';row['killRequestedAt']=time.monotonic();os.killpg(x.pid,signal.SIGKILL)
            try:x.wait(timeout=budget['budget_left'](time.monotonic(),end,end,True,.25))
            except subprocess.TimeoutExpired:row['unreapedPID']=x.pid
        row['cliReaped']=x is not None and x.poll()is not None;row['terminalReturnCode']=x.returncode if x is not None else None
        for p in [out,err]:
            if p.exists()and p.stat().st_size>65536:
                with p.open('r+b')as f:f.truncate(65536)
        row['wallSeconds']=time.monotonic()-began;save()
def inspect(cid,key):
    z=json.loads(cli(['docker','inspect',cid],key))[0];assert z['Id']==cid;return z
def exact_remove(resource,key):
    z=inspect(resource['id'],key+'-inspect');assert z['Name']=='/'+resource['name']and z['Config']['Image']==IMAGE and z['Config']['Labels'].get('instinct.ved-candidate-compiler')==resource['nonce']
    cli(['docker','rm','--force','--volumes',resource['id']],key+'-remove')
    assert not cli(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-candidate-compiler='+resource['nonce']],key+'-absence').strip();resource['absent']=True;save()
def create(case,mode,group=False,entry=None,argv=None):
    global launched
    assert not teardown and budget['case_admissible'](time.monotonic(),work_end),'no resource admission without100s work budget'
    assert launched<12;launched+=1;nonce=case['owner']['nonce'];name=case['owner']['name']+'-compiler';root=case['root'];resource={'name':name,'nonce':nonce,'case':case['mode'],'intentBeforeCreate':True};report['resources'].append(resource);case['resource']=resource;save()
    args=['docker','create','--pull','never','--platform','linux/amd64','--name',name,'--label','instinct.ved-candidate-compiler='+nonce,'--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges=true','--memory','128m','--memory-swap','128m','--cpus','0.25','--pids-limit','32','--log-driver','none','--mount','type=bind,src='+str(root)+',dst=/stage,bind-propagation=rprivate','--mount','type=bind,src='+str(case['T'])+',dst=/private,readonly','--entrypoint','node']
    if group:args+=['--group-add','1001']
    code=(P/'mechanism-tree.cjs').read_text()if entry is None else entry
    args += [IMAGE,'--max-old-space-size=64','-e',code]+([mode]if argv is None else argv)
    cid=cli(args,case['mode']+'-create',seconds=20).strip();assert len(cid)==64 and all(c in '0123456789abcdef'for c in cid);resource['id']=cid;save();z=inspect(cid,case['mode']+'-inspect');h=z['HostConfig'];assert z['Name']=='/'+name and z['Config']['Image']==IMAGE and z['Config']['Labels'].get('instinct.ved-candidate-compiler')==nonce and z['Config']['User']=='1000:1000'and z['Config']['Cmd']==args[args.index(IMAGE)+1:]and z['Config']['Entrypoint']==['node']
    assert h['Memory']==h['MemorySwap']==128*1024**2 and h['NanoCpus']==250000000 and h['PidsLimit']==32 and h['NetworkMode']=='none'and h['ReadonlyRootfs']and not h['Privileged']and h['CapDrop']==['ALL']and h['SecurityOpt']==['no-new-privileges=true']and not h['PortBindings']and not h['PidMode']and h['LogConfig']['Type']=='none'and h['GroupAdd']==(['1001']if group else None)
    assert {(m['Source'],m['Destination'],m['RW'],m['Propagation'])for m in z['Mounts']}=={(str(root),'/stage',True,'rprivate'),(str(case['T']),'/private',False,'rprivate')};resource['settingsVerified']=True;save();return resource,z

def newcase(mode):
    assert budget['case_admissible'](time.monotonic(),work_end),'case admission requires100s remaining work'
    C=BASE/mode;C.mkdir(mode=0o700);os.environ['RUNNER_TEMP']=str(C);O=C/'ved-candidate-compiler-evidence';O.mkdir();T=C/('ved-candidate-compiler-input-'+secrets.token_hex(8));T.mkdir(mode=0o700);root=T/'stage';root.mkdir();root.chmod(0o757);nonce=secrets.token_hex(8)
    owner={'nonce':nonce,'name':'ved-candidate-compiler-'+nonce,'image':IMAGE,'sourceDirName':T.name,'tempIdentityWithGid':controls['ident'](T.lstat()),'tempIdentity':{k:v for k,v in controls['ident'](T.lstat()).items()if k!='gid'},'durableStage':{'name':'stage','identity':controls['ident'](root.lstat()),'links':{}},'storageRoots':{'stage':str(root),'evidence':str(O),'dockerData':report['dockerRootDir']}}
    (O/'owner.json').write_text(json.dumps(owner));case={'mode':mode,'status':'STARTED','O':O,'T':T,'root':root,'owner':owner};report['cases'].append({'mode':mode,'root':str(root),'owner':owner,'status':'STARTED'});save();return case

def finish(case,successful=False,expect_failure=False):
    case['cleanupAttempted']=True;owner=case['owner'];O=case['O'];root=case['root'];deadline=min(end-15 if teardown else work_end,time.monotonic()+45);owner['cleanupDeadlineMonotonic']=deadline
    if successful:
        m=controls['measure'](root,owner['durableStage']['identity'],{},min(work_end,time.monotonic()+5));(O/'container-output').mkdir();(O/'container-output/host-postabsence-complete-stage.json').write_text(json.dumps(m));owner['frozenCustodyEarned']=True;owner['postAbsenceStageVectorSHA256']=m['vectorSHA256']
    (O/'owner.json').write_text(json.dumps(owner))
    try:
        assert case.get('resource',{}).get('absent'),'exact synthetic nonce absence required before stage finalization'
        assert controls['ident'](case['T'].lstat())==owner['tempIdentityWithGid']and not case['T'].is_symlink();assert controls['ident'](root.lstat())==owner['durableStage']['identity']and not root.is_symlink()
        if next(root.iterdir(),None)is None:
            root.rmdir();assert not root.exists();case.update(status='EXACT_NONCE_ABSENT_SAME_EMPTY_ROOT_REMOVED_NO_HELPER',emptyStageFinalization={'rootIdentity':owner['durableStage']['identity'],'emptyObserved':True,'runnerRmdir':True,'helperAcquired':False});report['cases'][-1].update({k:v for k,v in case.items()if k not in ['O','T','root','owner']});save();return
        result=runpy.run_path(str(P/'stage-cleanup-host.py'))['clean'](case['T'],O,P,owner,deadline);assert not expect_failure;case['status']='NORMAL0_CLEAN';case['cleanup']=result
    except BaseException as e:
        case['status']='RESIDUAL_EXPECTED'if expect_failure else'FAILED_RESIDUAL';case['failure']=type(e).__name__+': '+str(e);case['residualPath']=str(root);report['cases'][-1].update(status=case['status'],residualPath=str(root),failure=case['failure']);save();assert expect_failure
        assert root.exists();assert json.loads((O/'stage-cleanup-receipt.json').read_text())['status']=='CLEANUP_FAILED_OR_RESIDUAL_UNVERIFIED'
    report['cases'][-1].update({k:v for k,v in case.items()if k not in ['O','T','root','owner']});save()

save()
try:
    # Numeric work-expiry control exercises the exact shared policy without waiting or resources.
    try:budget['budget_left'](450,450,600,False,5)
    except AssertionError:pass
    else:raise AssertionError('expired work budget admitted')
    assert not budget['case_admissible'](450,450)and budget['budget_left'](450,450,600,True,45)==45
    report['simulatedWorkExpiry']={'workRejected':True,'newCaseRejected':True,'teardownSecondsAvailable':150,'oneHelper45sStillAvailable':True};save()
    cli(['docker','pull','--platform','linux/amd64',IMAGE],'image-pull-pinned',seconds=60)
    image=json.loads(cli(['docker','image','inspect',IMAGE],'image-preflight'))[0];assert image['Os']=='linux'and image['Architecture']=='amd64'
    docker_root=pathlib.Path(cli(['docker','info','--format','{{.DockerRootDir}}'],'docker-root').strip());assert docker_root.is_absolute();report['dockerRootDir']=str(docker_root);report['filesystems']={}
    for key,path in [('fixture',BASE),('dockerData',docker_root)]:
        st=path.stat();sv=os.statvfs(path);report['filesystems'][key]={'path':str(path),'device':st.st_dev,'freeBytes':sv.f_bavail*sv.f_frsize,'freeInodes':sv.f_favail};save();assert sv.f_bavail*sv.f_frsize>=8*1024**3 and sv.f_favail>=120000,'diagnostic free bytes/inode admission'
    for mode in ['ordinary','failed','group','reserve','scan','late','parent-error','expired','helper-group','policy']:
        current=newcase(mode);O=current['O'];root=current['root'];owner=current['owner']
        if mode in ['reserve','scan','late','parent-error']:
            resource,z=create(current,'writer');current['resource']=resource;gate={'Id':z['Id'],'Name':z['Name'],'ImageReference':z['Config']['Image'],'nonce':owner['nonce']};(O/'stage-watchdog-identity.json').write_text(json.dumps(gate));watch_end=min(work_end,time.monotonic()+20)
            with (O/'watch.stdout').open('xb')as a,(O/'watch.stderr').open('xb')as b:
                watcher=subprocess.Popen(['/usr/bin/python3','-B',str(P/'mechanism-watchdog-entry.py'),mode,str(O),resource['id'],str(watch_end)],env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','RUNNER_TEMP':os.environ['RUNNER_TEMP']},stdout=a,stderr=b)
            ready=min(work_end,time.monotonic()+2)
            while True:
                try:sample=json.loads((O/'stage-watchdog.json').read_text())
                except (FileNotFoundError,json.JSONDecodeError):sample={}
                if sample.get('samples',0)>=1:break
                assert time.monotonic()<ready and watcher.poll()is None;time.sleep(.025)
            cli(['docker','start',resource['id']],mode+'-start');ready=min(work_end,time.monotonic()+2)
            while not(root/'writer-ready').exists():assert time.monotonic()<ready and watcher.poll()is None;time.sleep(.025)
            if mode=='parent-error':
                try:raise RuntimeError('synthetic unrelated parent exception')
                except RuntimeError:
                    assert watcher.poll()is None and not(O/'stage-watchdog-stop').exists();current['watcherLiveBeforeWriterRemoval']=True;exact_remove(resource,mode+'-parent-error');assert watcher.poll()is None;(O/'stage-watchdog-stop').write_text('writer absence verified');watcher.wait(timeout=remaining(2));assert watcher.returncode==0
            else:
                if mode=='late':owner['frozenCheckpointsMeasured']=True;(O/'provisional-checkpoint.json').write_text(json.dumps({'measured':True,'earned':False}));(O/'synthetic-ready').write_text('success')
                (O/'fixture-trigger').write_text('test-only synthetic scan/reserve/late condition');watcher.wait(timeout=remaining(5));assert watcher.returncode==1 and(O/'stage-storage-failure.json').exists();w=json.loads((O/'stage-watchdog.json').read_text());current['watchdog']=w;assert w['writerStoppedOrPausedVerified'];terminal=inspect(resource['id'],mode+'-stopped');assert terminal['State']['Paused']or not terminal['State']['Running'];assert not owner.get('frozenCustodyEarned')
                if mode=='late':
                    try:runpy.run_path(str(P/'custody-gate.py'))['require_clean_watchdog'](O,owner,0,{'status':'WATCHDOG_STOPPED_WITHOUT_LATCH'})
                    except AssertionError:current['sharedProductionGateRejectedLateLatch']=True
                    else:raise AssertionError('late latch incorrectly admitted')
                exact_remove(resource,mode+'-after-watchdog')
            watcher=None;finish(current)
        else:
            if mode in ['expired','helper-group']:
                # Deadline/group guards reject before stdin or any content mutation.
                resource,z=create(current,mode,group=mode=='helper-group',entry=(P/'stage-cleanup-helper.cjs').read_text(),argv=[str(int(time.time()*1000)+(-1 if mode=='expired'else 3000))]);current['resource']=resource
                cli(['docker','start','--attach',resource['id']],mode+'-run',accept=(1,),seconds=3);terminal=inspect(resource['id'],mode+'-terminal');assert terminal['State']['ExitCode']==1 and not terminal['State']['OOMKilled'];exact_remove(resource,mode+'-expiry');assert next(root.iterdir(),None)is None;root.rmdir();current['status']='DEADLINE_OR_GROUP_HELPER_REJECTED_NO_RETRY_EMPTY_ROOT_REMOVED';report['cases'][-1]['status']=current['status'];save()
            else:
                policy=None
                if mode=='policy':
                    source=(P/'stage-cleanup-helper.cjs').read_text();budget=next(line for line in source.splitlines()if line.startswith('function cleanupBudget('));policy=(P/'mechanism-policy.cjs').read_text().replace('__BUDGET_FUNCTION__',budget)
                resource,z=create(current,mode,group=mode=='group',entry=policy);current['resource']=resource;output=cli(['docker','start','--attach',resource['id']],mode+'-run',seconds=40);terminal=inspect(resource['id'],mode+'-terminal');assert terminal['State']['ExitCode']==0 and not terminal['State']['OOMKilled'];current['treeResult']=output;exact_remove(resource,mode+'-tree')
                if mode=='failed':
                    sparse=(root/'sparse').lstat();current['sparseLogicalBytes']=sparse.st_size;current['sparseAllocatedBytes']=sparse.st_blocks*512;assert sparse.st_size>256*1024**2 and sparse.st_blocks*512<=1024**2
                    try:
                        with os.scandir(root/'private-temp')as private:next(private,None)
                    except PermissionError:current['hostDenied0700Traversal']=True
                    else:raise AssertionError('host unexpectedly enumerated UID1000 private temporary dir')
                finish(current,successful=mode=='ordinary')
        current=None
    report['status']='SYNTHETIC_MECHANISMS_RECORDED_NORMAL0_CLEANUP_REQUIRED'
except BaseException as e:report['status']='FAILED_NOT_PACKAGING_ADMISSION';report['failure']={'name':type(e).__name__,'message':str(e)}
finally:
    teardown=True;report['teardownBegan']=time.monotonic();report['teardownRemainingSeconds']=max(0,end-time.monotonic());save()
    signal.signal(signal.SIGTERM,signal.SIG_IGN);signal.signal(signal.SIGINT,signal.SIG_IGN)
    # Keep independent monitoring through exact writer absence. Never retry a cleanup helper.
    if current and current.get('resource',{}).get('id')and not current['resource'].get('absent'):
        try:exact_remove(current['resource'],'emergency-final')
        except BaseException as e:report['writerRemovalUnverified']=str(e)
    if watcher is not None:
        try:
            if current and current.get('resource',{}).get('absent'):(current['O']/'stage-watchdog-stop').write_text('exact writer absence verified')
            watcher.wait(timeout=remaining(5));report['watcherFinalExit']=watcher.returncode
        except BaseException as e:report['watcherResidualPID']=watcher.pid;report['watcherFinalizationFailure']=str(e)
    # Reconcile ambiguous creates by exact durable nonce only, never by a broad prefix.
    for i,r in enumerate(report['resources']):
        if r.get('absent'):continue
        try:
            ids=cli(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-candidate-compiler='+r['nonce']],'reconcile-'+str(i)).split();assert len(ids)<=1
            for cid in ids:r['id']=cid;exact_remove(r,'reconcile-resource-'+str(i))
            r['absent']=True
        except BaseException as e:r['residualOrUnverified']=str(e)
    if current and not current.get('cleanupAttempted')and current['root'].exists()and current.get('resource',{}).get('absent'):
        try:finish(current)
        except BaseException as e:report['emergencyStageResidual']={'path':str(current['root']),'failure':str(e),'noRetry':True}
    # Final exact-nonce reconciliation catches a daemon create completing after its killed CLI. No second create.
    for i,r in enumerate(report['resources']):
        try:
            ids=cli(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-candidate-compiler='+r['nonce']],'final-nonce-'+str(i)).split();assert len(ids)<=1
            for cid in ids:r['id']=cid;r['absent']=False;exact_remove(r,'late-create-'+str(i))
            assert not cli(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-candidate-compiler='+r['nonce']],'final-absence-'+str(i)).strip();r['finalNonceAbsent']=True
        except BaseException as e:r['finalNonceUnverified']=str(e);report['status']='FAILED_NOT_PACKAGING_ADMISSION'
    for c in report['cases']:
        root=pathlib.Path(c['root'])
        if root.exists():c['residualPath']=str(root);c['status']='STAGE_RESIDUAL_OR_UNVERIFIED';report['status']='FAILED_NOT_PACKAGING_ADMISSION'
    os.environ['RUNNER_TEMP']=old_temp;report['wallEnd']=time.monotonic();report['retainedDirectory']=str(BASE);report['noFullPackagingOrProductExecuted']=True;save()
    # Export only host evidence, never residual stage trees, private-temp contents or followed links.
    transport=BASE/'transport';transport.mkdir();pins=[];total=0
    candidates=[p for p in BASE.iterdir()if p.is_file()and not p.is_symlink()]
    for c in report['cases']:
        evidence=BASE/c['mode']/'ved-candidate-compiler-evidence'
        if evidence.exists():
            for folder,dirs,files in os.walk(evidence,followlinks=False):
                remaining();dirs[:]=[d for d in dirs if not(pathlib.Path(folder)/d).is_symlink()]
                assert len(dirs)<=100 and len(candidates)+len(files)<=4096
                candidates.extend(pathlib.Path(folder)/f for f in files)
    for src in candidates:
        remaining();st=src.lstat();assert stat.S_ISREG(st.st_mode)and st.st_uid==1001 and st.st_nlink==1 and st.st_size<=8*1024**2;total+=st.st_size;assert total<=64*1024**2
        relative=src.relative_to(BASE);dest=transport/relative;dest.parent.mkdir(parents=True,exist_ok=True);data=src.read_bytes();remaining();dest.write_bytes(data);remaining();pins.append({'path':str(relative),'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
    (transport/'TRANSPORT-PINS.json').write_text(json.dumps(pins,indent=2))
print(json.dumps({'status':report['status'],'receipt':str(ledger),'residualCases':[c['mode']for c in report['cases']if c.get('residualPath')]}))
# Any unexpected residual is failure, never clean completion or a retry permission.
raise SystemExit(1 if any(c.get('residualPath')for c in report['cases'])or report['status']=='FAILED_NOT_PACKAGING_ADMISSION'else 0)
