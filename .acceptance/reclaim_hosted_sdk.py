"""One exact unused preinstalled SDK on a fresh disposable hosted runner only."""
import os,pathlib,subprocess,json,stat
out=pathlib.Path(os.environ['RUNNER_TEMP'])/'del-docker-evidence';out.mkdir(exist_ok=True)
report={'before':os.statvfs(out).f_bavail*os.statvfs(out).f_frsize}
def save(): (out/'sdk-reclaim.json').write_text(json.dumps(report,indent=2)+'\n')
save()
assert os.environ.get('GITHUB_ACTIONS')=='true'
assert os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted'
assert os.environ.get('RUNNER_OS')=='Linux'
assert os.environ.get('ImageOS')=='ubuntu26'
assert os.environ.get('GITHUB_RUN_ATTEMPT')=='1'
p=pathlib.Path('/usr/local/lib/android/sdk')
for a in [pathlib.Path('/usr'),pathlib.Path('/usr/local'),pathlib.Path('/usr/local/lib'),p.parent,p]:
 s=a.lstat();assert stat.S_ISDIR(s.st_mode)and s.st_uid==0 and not stat.S_ISLNK(s.st_mode)
assert str(p.resolve(strict=True))==str(p)
assert os.environ.get('ANDROID_HOME')==str(p)and os.environ.get('ANDROID_SDK_ROOT')==str(p)
processes=subprocess.check_output(['ps','-eo','pid=,args='],text=True)
for line in processes.splitlines():
 assert not any(marker in line for marker in [str(p)+'/','/platform-tools/adb','/emulator/emulator','sdkmanager','avdmanager'])
size=int(subprocess.check_output(['du','-skx',str(p)],text=True).split()[0]);assert 100000<=size<=40000000
report.update(path=str(p),realpath=str(p.resolve()),uid=p.stat().st_uid,sizeKiB=size,scope='fresh github-hosted ubuntu26 unused Android SDK only');save()
subprocess.run(['sudo','rm','-rf','--one-file-system','--',str(p)],check=True,timeout=60)
assert not p.exists();report['after']=os.statvfs(out).f_bavail*os.statvfs(out).f_frsize;report['removed']=True;save();print(json.dumps(report))
