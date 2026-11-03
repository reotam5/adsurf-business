#!/bin/sh
# DEV image retention: keep what is deployed plus one previous build, per component.
# Applies to the independently deployed adsurf-dev-api and adsurf-dev-web repositories only.
# Never touches worker, db-migrate, studio-render, adsurf-business-*, volumes, or containers.
# Usage: dev-retain-images.sh           (dry run, prints what would be removed)
#        dev-retain-images.sh --apply   (removes the extra tags)
# Run after every DEV deploy. Docker refuses to remove an image a container uses.
set -eu
APPLY=${1:-}
used_ids=$(docker ps -a --format '{{.Image}}' | xargs -r -n1 docker image inspect --format '{{.Id}}' 2>/dev/null | sort -u)
for repo in adsurf-dev-api adsurf-dev-web; do
  # image ids for this repo, newest first
  ids=$(docker images --no-trunc --format '{{.CreatedAt}}|{{.ID}}' "$repo" | sort -r | awk -F'|' '!seen[$2]++ {print $2}')
  keep=""
  prev=0
  for id in $ids; do
    if echo "$used_ids" | grep -qx "$id"; then keep="$keep $id"; fi
  done
  for id in $ids; do
    echo "$keep" | grep -q "$id" && continue
    if [ "$prev" -lt 1 ]; then keep="$keep $id"; prev=$((prev+1)); fi
  done
  for id in $ids; do
    echo "$keep" | grep -q "$id" && continue
    for tag in $(docker images --no-trunc --format '{{.ID}} {{.Repository}}:{{.Tag}}' "$repo" | awk -v i="$id" '$1==i {print $2}'); do
      if [ "$APPLY" = "--apply" ]; then docker rmi "$tag" >/dev/null 2>&1 && echo "removed $tag" || echo "kept (in use) $tag"; else echo "would remove $tag"; fi
    done
  done
done
