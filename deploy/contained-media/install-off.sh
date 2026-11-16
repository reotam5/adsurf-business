#!/bin/bash
set -euo pipefail
# Offline installation only. Never starts units or enables API gates.
[ "$(id -u)" = 0 ]
SRC=${1:?source directory required}
# Fail closed before any read/copy: each source and destination component must
# be root-owned, not writable by other users, and never a symlink. Source must
# already be staged by root in an immutable directory; no user-writable /tmp.
trusted_path() {
 python3 - "$1" <<'PYTRUST'
import os,sys,stat
p=os.path.abspath(sys.argv[1]);cur='/'
for part in p.strip('/').split('/'):
 cur=os.path.join(cur,part)
 if not os.path.lexists(cur):break
 s=os.lstat(cur)
 if stat.S_ISLNK(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022:raise SystemExit('unsafe root-owned path')
PYTRUST
}
trusted_path "$SRC"
for d in /opt/adsurf-dev-media /etc/adsurf-dev-media /var/lib/adsurf-dev-media /run/adsurf-dev-media /etc/systemd/system;do trusted_path "$d";done
trusted_path "$SRC/SHA256SUMS"
(cd "$SRC" && sha256sum -c SHA256SUMS)
for u in adsurf-dev-compose adsurf-dev-media-probe;do
 state=$(systemctl is-active "$u" || true)
 case "$state" in active|activating|deactivating|reloading) echo 'Refusing active unit overwrite' >&2;exit 1;;esac
done
# Only explicit regular root-owned source/config, never symlink indirection.
for f in supervisor.py probe.py probe-launch.py compose-operator.py compose_workspace_cleanup.py compose-workspace-offline-clean.py media-api-workspace-start.sh checked-resume.mjs checked-alerts.mjs operator.json supervisor.conf adsurf-dev-compose.service adsurf-dev-media-probe.service;do
 trusted_path "$SRC/$f";test -f "$SRC/$f";test ! -L "$SRC/$f";test "$(stat -c %u "$SRC/$f")" = 0
done
for f in supervisor.py probe.py probe-launch.py compose-operator.py compose_workspace_cleanup.py compose-workspace-offline-clean.py media-api-workspace-start.sh checked-resume.mjs checked-alerts.mjs operator.json supervisor.conf adsurf-dev-compose.service adsurf-dev-media-probe.service;do test -f "$SRC/$f";done
install -d -m 755 -o root -g root /opt/adsurf-dev-media
install -d -m 700 -o root -g root /etc/adsurf-dev-media /var/lib/adsurf-dev-media
install -d -m 700 -o root -g root /var/lib/adsurf-dev-media/{jobs,results,probe}
install -d -m 755 -o root -g root /run/adsurf-dev-media
for f in supervisor.py probe.py probe-launch.py compose-operator.py compose_workspace_cleanup.py compose-workspace-offline-clean.py media-api-workspace-start.sh checked-resume.mjs checked-alerts.mjs;do install -m 644 -o root -g root "$SRC/$f" /opt/adsurf-dev-media/;done
for f in operator.json supervisor.conf;do install -m 600 -o root -g root "$SRC/$f" /etc/adsurf-dev-media/;done
for f in adsurf-dev-compose.service adsurf-dev-media-probe.service;do install -m 644 -o root -g root "$SRC/$f" /etc/systemd/system/;done
# Compare every installed byte to the reviewed source. Reviewed SHA256SUMS
# itself is supplied through the same root-only immutable staging boundary.
(cd "$SRC" && sha256sum -c SHA256SUMS)
for f in supervisor.py probe.py probe-launch.py compose-operator.py compose_workspace_cleanup.py compose-workspace-offline-clean.py media-api-workspace-start.sh checked-resume.mjs checked-alerts.mjs;do cmp "$SRC/$f" "/opt/adsurf-dev-media/$f";done
for f in operator.json supervisor.conf;do cmp "$SRC/$f" "/etc/adsurf-dev-media/$f";done
for f in adsurf-dev-compose.service adsurf-dev-media-probe.service;do cmp "$SRC/$f" "/etc/systemd/system/$f";done
# Persistent maintenance inode. Never truncate, replace or unlink a live lock.
trusted_path /var/lib/adsurf-dev-media-maintenance
install -d -m755 -o root -g root /var/lib/adsurf-dev-media-maintenance
if [ ! -e /var/lib/adsurf-dev-media-maintenance/api.lock ];then
 (set -o noclobber; umask 022; : > /var/lib/adsurf-dev-media-maintenance/api.lock)
fi
trusted_path /var/lib/adsurf-dev-media-maintenance/api.lock
test -f /var/lib/adsurf-dev-media-maintenance/api.lock
test "$(stat -c %a /var/lib/adsurf-dev-media-maintenance/api.lock)" = 644
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/adsurf-dev-compose.service /etc/systemd/system/adsurf-dev-media-probe.service
for u in adsurf-dev-compose adsurf-dev-media-probe;do test "$(systemctl is-active "$u" || true)" != active;done
printf 'INSTALLED_OFF_NO_UNITS_STARTED_NO_API_GATES_CHANGED\n'
