#!/bin/sh
set -eu
# BusyBox flock has no --no-fork. Lock inherited FD9 instead; exec preserves
# FD9 on the same open file description, with Node as the child of mandatory Docker init (init:true).
exec 9</media-maintenance/api.lock
/usr/bin/flock -sn 9
exec /usr/local/bin/node dist/node-studio-server.js
