#!/usr/bin/env bash
set -euo pipefail
commit=${1:?full commit required}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ "$(git rev-parse HEAD)" == "$commit" ]] || { echo 'Checkout identity mismatch'; exit 2; }
# Never package a dirty checkout or hidden local credentials.
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Clean committed checkout required'; exit 2; }
output=${2:?output directory outside checkout required}
mkdir -p "$output"
for service in api web; do
 docker build --platform linux/amd64 --target "studio-$service" \
  --label "org.opencontainers.image.revision=$commit" \
  --label 'org.opencontainers.image.source=https://github.com/reotam5/adsurf-business' \
  -t "adsurf-release-$service:$commit" .
 docker save "adsurf-release-$service:$commit" | gzip -1 > "$output/$service.tar.gz"
done
python3 scripts/release/manifest.py create "$output" --commit "$commit"
