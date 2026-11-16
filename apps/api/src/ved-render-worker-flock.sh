#!/bin/sh
set -eu
: "${VED_RENDER_SPOOL_DIR:?bounded spool required}"
umask 077
mkdir -p "$VED_RENDER_SPOOL_DIR"
lock="$VED_RENDER_SPOOL_DIR/.ved-worker.lock"
exec 9>>"$lock"
flock --exclusive --nonblock 9
export VED_SPOOL_LOCK_HELD=1 VED_SPOOL_LOCK_FD=9 VED_SPOOL_LOCK_FILE="$lock"
exec "$@"
