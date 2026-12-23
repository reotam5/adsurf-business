#!/usr/bin/python3 -B
"""Candidate offline-only API workspace cleanup. Fixed paths, root operator."""

import os, stat, sys, subprocess, json, sqlite3, re, shutil, fcntl

BASE = '/var/lib/adsurf-dev-media-api-work'
CONFIG = '/etc/adsurf-dev-media/operator.json'
STATE = '/var/lib/adsurf-dev-media/state.db'


def trusted(path):
    cur = '/'
    for part in os.path.abspath(path).strip('/').split('/'):
        cur = os.path.join(cur, part)
        s = os.lstat(cur)
        if stat.S_ISLNK(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise RuntimeError('unsafe config path')


if os.geteuid() != 0:
    raise RuntimeError('root required')
sys.dont_write_bytecode = True
trusted(CONFIG)
trusted(STATE)
LOCK = '/var/lib/adsurf-dev-media-maintenance/api.lock'
trusted(LOCK)
maintenance_fd = os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW)
fcntl.flock(maintenance_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
# Exclusive held through inventory checks and all deletion. All API starts must
# use the shared-lock entrypoint against this same root-owned persistent inode.

trusted('/opt/adsurf-dev-media/compose_workspace_cleanup.py')
with open(CONFIG) as f:
    c = json.load(f)
old, actor = sys.argv[1:]
if len(old) != 64 or not actor.strip() or len(actor) > 100:
    raise RuntimeError('full stopped incarnation and actor required')
i = json.loads(subprocess.check_output(['docker', 'inspect', old], text=True))[0]
l = i['Config'].get('Labels', {})
if (
    c['environment'] != 'dev'
    or i['Id'] != old
    or i['Name'] != '/' + c['api_container']
    or i['State']['Running']
    or i['State'].get('Paused')
    or l.get('com.docker.compose.project') != c['compose_project']
    or l.get('com.docker.compose.service') != c['compose_service']
    or i['Image'] != c['api_image_id']
):
    raise RuntimeError('old API not proven quiescent')
con = sqlite3.connect('file:' + STATE + '?mode=ro', uri=True)
if con.execute("select 1 from lease where state!='free'").fetchone():
    raise RuntimeError('host lease not free')
# All API containers for this DEV compose service must be stopped, not merely old.
ids = subprocess.check_output(
    ['docker', 'ps', '-q', '--filter', 'label=com.docker.compose.project=' + c['compose_project'], '--filter', 'label=com.docker.compose.service=' + c['compose_service']], text=True
).strip()
if ids:
    raise RuntimeError('another API incarnation live')
s = os.lstat(BASE)
if not stat.S_ISDIR(s.st_mode) or s.st_uid != 10001 or s.st_mode & 0o777 != 0o700:
    raise RuntimeError('unexpected workspace owner/mode')
sys.path.insert(0, '/opt/adsurf-dev-media')
from compose_workspace_cleanup import clean_owned_offline

print(clean_owned_offline(BASE, 10001))
print('OFFLINE_ONLY_NO_ACTIVE_WRITER_CLEANUP_COMPLETE')
