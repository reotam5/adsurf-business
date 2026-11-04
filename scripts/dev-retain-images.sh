#!/usr/bin/env bash
# No rollback images retained. Run ONLY after replacement is verified running.
# Default dry-run. --apply requires --replacement-verified. No volumes/cache prune.
set -euo pipefail
APPLY=0; VERIFIED=0
for arg in "$@"; do case "$arg" in --apply) APPLY=1;; --replacement-verified) VERIFIED=1;; *) echo "Unknown argument: $arg" >&2; exit 2;; esac; done
[ "$APPLY" = 0 ] || [ "$VERIFIED" = 1 ] || { echo 'Refused: replacement must be verified running' >&2; exit 1; }
PROTECTED_FILE=${PROTECTED_FILE:-/opt/adsurf-repo/adsurf-dev/protected-image-tags}
[ -r "$PROTECTED_FILE" ] || { echo 'Refused: protected baseline inventory unavailable' >&2; exit 1; }
used_ids=$(docker ps -aq | xargs -r docker inspect --format '{{.Image}}' | sort -u)
while read -r tag; do
 id=$(docker image inspect "$tag" --format '{{.Id}}')
 printf '%s\n' "$used_ids" | grep -Fxq "$id" && continue
 # Protect entire image if any of its tags is a registered baseline.
 protected=0
 while read -r alias; do grep -qxF "$alias" "$PROTECTED_FILE" && protected=1; done < <(docker image inspect "$tag" --format '{{range .RepoTags}}{{println .}}{{end}}')
 [ "$protected" = 0 ] || continue
 # Optional in-progress chain tag, never treated as a retained rollback.
 [ -z "${CANDIDATE_TAG:-}" ] || [ "${tag##*:}" != "$CANDIDATE_TAG" ] || continue
 if [ "$APPLY" = 1 ]; then docker image rm "$tag"; else echo "would remove $tag"; fi
done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^adsurf-dev-(api|web|worker|db-migrate):sha-[0-9a-f]+$' || true)
