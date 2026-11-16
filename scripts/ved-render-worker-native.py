#!/usr/bin/env python3
"""Native POSIX worker entrypoint. Stable inode, inherited owning descriptor, no TTL."""
import fcntl, os, sys
if len(sys.argv)<2: raise SystemExit("usage: ved-render-worker-native.py node worker.js")
spool=os.environ["VED_RENDER_SPOOL_DIR"]
os.umask(0o077)
os.makedirs(spool,exist_ok=True)
lock=os.path.join(spool,".ved-worker.lock")
fd=os.open(lock,os.O_RDWR|os.O_CREAT|getattr(os,"O_NOFOLLOW",0),0o600)
fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
if fd != 9:
 os.dup2(fd,9,inheritable=True)
 os.close(fd)
os.set_inheritable(9,True)
os.environ.update(VED_SPOOL_LOCK_HELD="1",VED_SPOOL_LOCK_FD="9",VED_SPOOL_LOCK_FILE=lock)
os.execvpe(sys.argv[1],sys.argv[1:],os.environ)
