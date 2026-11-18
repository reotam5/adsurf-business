# Test-only entrypoint. Production watchdog source is unmodified.
import pathlib,sys,runpy,os,time,types,json
P=pathlib.Path(__file__).resolve().parent
mode=sys.argv[1];O=pathlib.Path(sys.argv[2]);cid=sys.argv[3];end=sys.argv[4]
assert mode in ['reserve','scan','late','parent-error']
original=runpy.run_path;real_statvfs=os.statvfs;real_live=original(str(P/'durable-stage.py'))['live_bounds']
def injected_run(path,*args,**kw):
    result=original(path,*args,**kw)
    if pathlib.Path(path)==P/'durable-stage.py':
        def sample(*a,**k):
            if (O/'fixture-trigger').exists():
                if mode=='scan':time.sleep(.8)
                if mode=='late':raise AssertionError('synthetic late failure after provisional checkpoint')
            return real_live(*a,**k)
        result['live_bounds']=sample
    return result
runpy.run_path=injected_run
def sampled_statvfs(path):
    actual=real_statvfs(path)
    if mode=='reserve'and(O/'fixture-trigger').exists():
        return types.SimpleNamespace(f_bavail=0,f_frsize=actual.f_frsize,f_favail=actual.f_favail)
    return actual
os.statvfs=sampled_statvfs
sys.argv=[str(P/'stage-watchdog.py'),str(O),cid,end]
original(str(P/'stage-watchdog.py'),run_name='__main__')
