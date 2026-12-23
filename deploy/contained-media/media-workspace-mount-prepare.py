#!/usr/bin/python3 -B
# Root-only optional compose workspace preparation. Never gates whole API.
import os, stat, subprocess, fcntl

BASE = '/var/lib/adsurf-dev-media-api-work'
LOCK = '/var/lib/adsurf-dev-media-maintenance/api.lock'
if os.geteuid() != 0:
    raise RuntimeError('root required')


def trusted(p):
    cur = '/'
    for part in p.strip('/').split('/'):
        cur = os.path.join(cur, part)
        s = os.lstat(cur)
        if stat.S_ISLNK(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise RuntimeError('unsafe root path')


trusted('/var/lib')
trusted(LOCK)
fd = os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW)
fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
if not os.path.lexists(BASE):
    os.mkdir(BASE, 0o700)
    os.chown(BASE, 10001, 10001)
s = os.lstat(BASE)
if not stat.S_ISDIR(s.st_mode) or s.st_uid != 10001 or s.st_gid != 10001 or s.st_mode & 0o777 != 0o700:
    raise RuntimeError('workspace identity mismatch')


def mounts():
    return [l.split() for l in open('/proc/self/mountinfo') if l.split()[4] == BASE]


if not mounts():
    subprocess.run(['mount', '--bind', BASE, BASE], check=True)
# Idempotent source-local flags. No unmount, replace, or directory cleanup.
subprocess.run(['mount', '-o', 'remount,bind,rw,noexec,nosuid,nodev', BASE], check=True)
m = mounts()
if len(m) != 1 or not {'rw', 'noexec', 'nosuid', 'nodev'} <= set(m[0][5].split(',')):
    raise RuntimeError('workspace mount mismatch')
print('OPTIONAL_COMPOSE_WORKSPACE_PREPARED_API_UNRELATED_HEALTH_NOT_GATED')
