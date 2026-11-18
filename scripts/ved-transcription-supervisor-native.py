#!/usr/bin/env python3
"""Own the durable supervisor flock across node exec. No container runs here."""
import fcntl, os, sys
if sys.platform != 'linux': raise SystemExit('contained ASR supervisor requires qualified Linux host')
if len(sys.argv)<2: raise SystemExit('usage: supervisor-native.py node entrypoint.js')
root=os.environ['VED_TRANSCRIPTION_SUPERVISOR_ROOT']
os.umask(0o077)
os.makedirs(root,mode=0o700,exist_ok=True)
lock=os.path.join(root,'.supervisor.lock')
fd=os.open(lock,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
if fd != 9:
 os.dup2(fd,9,inheritable=True);os.close(fd)
os.set_inheritable(9,True)
os.environ.update(VED_TRANSCRIPTION_LOCK_FD='9')
os.execvpe(sys.argv[1],sys.argv[1:],os.environ)
