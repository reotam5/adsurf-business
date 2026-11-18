#!/usr/bin/env python3
# Independent host watchdog. Source only until a separate finite admission.
import os,pathlib,subprocess,time,signal,json,hashlib
P=pathlib.Path(__file__).resolve().parent;Q=pathlib.Path(os.environ['VED_ACCEPTED_SOURCE_DIR']);T=pathlib.Path(os.environ['RUNNER_TEMP']);O=T/'ved-candidate-compiler-evidence';start=time.monotonic();deadline=start+1260;report={'status':'PACKAGING_WRAPPER_RUNNING','noRetry':True};child=None

def bytes_now():
    if not O.exists():return 0
    return sum(f.lstat().st_size for f in O.rglob('*')if f.is_file()and not f.is_symlink())
def stop():
    if child is not None and child.poll()is None:
        try:os.killpg(child.pid,signal.SIGTERM)
        except ProcessLookupError:pass
        try:child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid,signal.SIGKILL);remaining=deadline-time.monotonic()
            if remaining>0:child.wait(timeout=min(1,remaining))
            if child.poll()is None:report['ownedCliReaping']='UNVERIFIED_AFTER_BOUNDED_KILL'
def interrupted(sig,frame):raise InterruptedError('host wrapper cancellation')
signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
try:
    env={k:os.environ[k]for k in ['RUNNER_TEMP','GITHUB_SHA','VED_ACCEPTED_SOURCE_DIR']};env.update(PATH='/usr/bin:/bin',LANG='C',LC_ALL='C')
    child=subprocess.Popen(['/usr/bin/python3','-B',str(P/'outer-packaging.py')],env=env,start_new_session=True)
    while child.poll()is None:
        if time.monotonic()>deadline:raise TimeoutError('independent1260s outer watchdog')
        if bytes_now()>192*1024**2:raise OverflowError('independent192MiB evidence cap')
        time.sleep(.25)
    report['outerExit']=child.returncode;assert child.returncode==0;report['status']='PACKAGING_WRAPPER_CAPTURED_PENDING_REVIEW'
except BaseException as e:report['status']='PACKAGING_WRAPPER_FAILED';report['failure']={'name':type(e).__name__,'message':str(e)}
finally:
    signal.signal(signal.SIGTERM,signal.SIG_IGN);signal.signal(signal.SIGINT,signal.SIG_IGN)
    try:stop()
    except BaseException as e:report['ownedCliReaping']='UNVERIFIED_'+type(e).__name__
    try:
        x=subprocess.run(['/usr/bin/python3','-B',str(P/'cleanup-paused-only.py')],timeout=50,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C','RUNNER_TEMP':str(T),'GITHUB_SHA':os.environ['GITHUB_SHA']});report['fallbackExit']=x.returncode;assert x.returncode==0
    except BaseException as e:report['status']='PACKAGING_WRAPPER_CLEANUP_BLOCKED';report['cleanupFailure']=str(e)
    O.mkdir(exist_ok=True);report['wallSeconds']=time.monotonic()-start;(O/'packaging-wrapper.json').write_text(json.dumps(report,indent=2)+'\n')
raise SystemExit(0 if report['status']=='PACKAGING_WRAPPER_CAPTURED_PENDING_REVIEW'else 1)
