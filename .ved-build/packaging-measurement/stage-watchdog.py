# Independent host-only durable-stage watchdog. No product imports.
import os,pathlib,json,runpy,time,signal,subprocess,sys,hashlib,stat,selectors
P=pathlib.Path(__file__).resolve().parent;O=pathlib.Path(sys.argv[1]);cid=sys.argv[2];end=float(sys.argv[3]);owner=json.loads((O/'owner.json').read_text());T=pathlib.Path(os.environ['RUNNER_TEMP'])/owner['sourceDirName'];root=T/owner['durableStage']['name'];C=runpy.run_path(str(P/'durable-stage.py'));path=O/'stage-watchdog.json';latch=O/'stage-storage-failure.json';stop=O/'stage-watchdog-stop';began=time.monotonic()
assert len(cid)==64 and all(c in '0123456789abcdef'for c in cid)
identity_gate=json.loads((O/'stage-watchdog-identity.json').read_text());assert identity_gate=={'Id':cid,'Name':'/'+owner['name']+'-compiler','ImageReference':owner['image'],'nonce':owner['nonce']}
report={'status':'WATCHDOG_STARTING','container':cid,'nonce':owner['nonce'],'cadenceSeconds':.25,'walkTimeoutSeconds':.5,'stopPolicySeconds':4,'limits':C['LIMITS'],'byteReserve':2*1024**3,'inodeReserve':65536,'hardFilesystemQuota':False,'samples':0,'maxWalkSeconds':0,'maxObservedStageBytes':0}
def save():path.write_text(json.dumps(report,indent=2))
def freeze_alarm(sig,frame):raise TimeoutError('independent stage walk500ms exceeded')
def bounded_cli(args,seconds):
    begin=time.monotonic();x=None;out=None;error=None
    try:
        x=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'})
        streams={};selector=selectors.DefaultSelector();stop_at=min(end,begin+seconds)
        try:
            for key,pipe in [('stdout',x.stdout),('stderr',x.stderr)]:
                os.set_blocking(pipe.fileno(),False);selector.register(pipe,selectors.EVENT_READ,key);streams[key]=bytearray()
            while selector.get_map()or x.poll()is None:
                assert time.monotonic()<stop_at,'watchdog CLI deadline'
                for event,_ in selector.select(min(.025,max(0,stop_at-time.monotonic()))):
                    chunk=os.read(event.fd,16384)
                    if not chunk:selector.unregister(event.fileobj);continue
                    target=streams[event.data];assert len(target)+len(chunk)<=65536,'watchdog CLI live stream cap';target.extend(chunk)
            out=bytes(streams['stdout']);err=bytes(streams['stderr']);return {'exit':x.returncode,'stdout':out.decode('utf8','replace'),'stderrBytes':len(err),'stderrSHA256':hashlib.sha256(err).hexdigest(),'wallSeconds':time.monotonic()-begin}
        finally:
            selector.close()
            for pipe in [x.stdout,x.stderr]:pipe.close()

    finally:
        if x is not None and x.poll()is None:
            try:os.killpg(x.pid,signal.SIGKILL)
            except ProcessLookupError:pass
            remaining=min(.25,max(0,end-time.monotonic()))
            if remaining>0:
                try:x.wait(timeout=remaining)
                except subprocess.TimeoutExpired:pass
            if x.poll()is None:report.setdefault('unreapedCliPIDs',[]).append(x.pid)
def stop_exact():
    # Authority is exact durable ID+nonce+image, checked before affecting writer.
    # Parent's host-only inspection binds this immutable full ID before writer start.
    # Do not spend the first stop budget waiting for another daemon inspection.
    assert identity_gate=={'Id':cid,'Name':'/'+owner['name']+'-compiler','ImageReference':owner['image'],'nonce':owner['nonce']}
    report['stopActions']=[]
    try:
        r=bounded_cli(['docker','pause',cid],.75);report['stopActions'].append({'pause':r});assert r['exit']==0
    except BaseException as e:
        report['stopActions'].append({'pauseUnverified':type(e).__name__})
        try:report['stopActions'].append({'kill':bounded_cli(['docker','kill','--signal','KILL',cid],.75)})
        except BaseException as k:report['stopActions'].append({'killUnverified':type(k).__name__})
    try:
        state=bounded_cli(['docker','inspect',cid],.75);zz=json.loads(state['stdout'])[0];report['writerStoppedOrPausedVerified']=zz['Id']==cid and (zz['State']['Paused']or not zz['State']['Running']);report['terminalState']=zz['State']
    except BaseException as e:report['writerStoppedOrPausedVerified']=False;report['stopVerificationFailure']=type(e).__name__
try:
    signal.signal(signal.SIGALRM,freeze_alarm);signal.signal(signal.SIGTERM,lambda sig,frame:(_ for _ in ()).throw(InterruptedError('watchdog terminated')));report['status']='WATCHING';save()
    while True:
        assert time.monotonic()<end-4,'original phase stop reserve reached'
        start=time.monotonic();signal.setitimer(signal.ITIMER_REAL,.5)
        try:
            assert C['ident'](T.lstat())==owner['tempIdentityWithGid']and not T.is_symlink();observed={}
            for key,folder in owner['storageRoots'].items():
                stats=os.statvfs(folder);observed[key]={'freeBytes':stats.f_bavail*stats.f_frsize,'freeInodes':stats.f_favail};assert observed[key]['freeBytes']>=2*1024**3 and observed[key]['freeInodes']>=65536,'host free bytes/inodes reserve '+key
            free=observed['stage']['freeBytes'];inodes=observed['stage']['freeInodes'];report['lastFilesystemReserves']=observed
            total=C['live_bounds'](root,owner['durableStage']['identity'],min(end,start+.5))
            evidence=sum(p.lstat().st_size for p in O.rglob('*')if p.is_file()and not p.is_symlink());assert evidence<=192*1024**2,'global evidence cap'
        finally:signal.setitimer(signal.ITIMER_REAL,0)
        elapsed=time.monotonic()-start;report.update(samples=report['samples']+1,lastFreeBytes=free,lastFreeInodes=inodes,lastStage=total,maxWalkSeconds=max(report['maxWalkSeconds'],elapsed),maxObservedStageBytes=max(report['maxObservedStageBytes'],total['bytes']),lastMonotonic=time.monotonic());save()
        if stop.exists():break
        time.sleep(.25)
    assert not latch.exists();report['status']='WATCHDOG_STOPPED_WITHOUT_LATCH';save()
except BaseException as e:
    signal.setitimer(signal.ITIMER_REAL,0);report['status']='STORAGE_SAFETY_FAILURE_LATCHED';report['failure']={'name':type(e).__name__,'message':str(e)};report['latchedMonotonic']=time.monotonic()
    # Latch before stopping; no successful child result may overrule this host-only record.
    try:
        with latch.open('x')as f:f.write(json.dumps({'status':report['status'],'failure':report['failure'],'container':cid,'nonce':owner['nonce']},indent=2));f.flush();os.fsync(f.fileno())
    except BaseException as le:report['latchWriteFailure']=type(le).__name__
    try:stop_exact()
    except BaseException as se:report['stopFailure']={'name':type(se).__name__,'message':str(se)}
    report['detectionToStopSeconds']=time.monotonic()-report['latchedMonotonic'];save();raise SystemExit(1)
