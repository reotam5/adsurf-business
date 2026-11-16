#!/bin/sh
# Optional install-time preparation, never invoked by application startup.
# Requires root. Review mount persistence on your deployment host.
set -eu
image=${1:?usage: provision-spool.sh /absolute/spool.img /absolute/mount-dir}
mountpoint=${2:?mount directory required}
[ ! -e "$image" ] || { echo "refusing to replace existing image" >&2; exit 1; }
mkdir -p "$mountpoint"
truncate -s 8G "$image"
mkfs.ext4 -F "$image"
mount -o loop,nosuid,nodev,noexec "$image" "$mountpoint"
chown 1000:1000 "$mountpoint"
chmod 700 "$mountpoint"
printf 'Set VED_RENDER_SPOOL_HOST_DIR=%s and persist this mount before enabling the service. One worker per mount.\n' "$mountpoint"
