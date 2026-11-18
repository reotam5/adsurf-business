Newest production corrections and the unexecuted synthetic-only launcher are described in MECHANISM-SOURCE-REVIEW.md. It supersedes earlier watcher/failure-enumeration details.

Current consolidated corrections in V5-CONSOLIDATED-CORRECTION.md supersede watcher/failure-inventory details below.

# Durable v5 integration candidate

SOURCE REVIEW ONLY. No new run, push, build, compiler, Docker container or product runtime was invoked in this preparation. Historical v3/v4 remain failed. This is an integration candidate with material review gaps, not an execution recommendation.

## Exact scope

The authentic npm argv/cwd/config/scripts/source/dependencies remain unchanged. Strict core vector44e247122317f3b2cea337f3413da6e0e9f93a9777d92651b880e6a9439c0721 and actual-normal vector07f61dde58ad10789419b08353f68616b6b85e4d1a86af7f53749122ef1b62f7 remain separate. Exact normal1318 rows, strict1312 non-six rows and both pinned fulltexts for six finite union permutations form the new comparison criterion. No broad normalization, compiler-certificate rewrite or retrospective success.

Actual build root /work/compiler-product becomes an exact new durable host bind. The host checks all source/generated/core/assets/metadata and exact dependency symlinks directly under verified pause, confirms pause again, force-removes the build container without resume, verifies exact ID absence, then hashes the same complete tree again. Normal npm exit is distinct from forced terminal. readonly snapshot equality remains a separate input claim.

## Ownership and topology

Fresh root initially0757, runnerUID/GID1001, under verified0700 runner parent. Node build and cleanup require UID/GID/groups1000; stage GID must not be in their groups. The matching-group case denies write in the POSIX model; actual cross-UID behavior remains unmeasured. Initial0757 permits ordinary workspace enumeration and creation without changing child umask or descendant modes. No later broad chmod/chown/sudo/mapping workaround.

Owner ledger is fsynced before compiler acquisition and includes parent/root device/inode/UID/GID/mode, exact bind, expected dependency link rows, and checked groups. A separate readonly stage-binding file lets the child bind stat to the same host object. Other container bind aliases and nested stage mounts are rejected. No installer receives stage. Parent privacy does not protect against privileged host users, daemon access or an alternate bind; those are not claimed away.

## Complete tree checks

Python directory-FD/O_NOFOLLOW traversal hashes regular files in bounded chunks, with pre/post fstat identity,size,time,UID,GID,mode,nlink checks. Regulars must be UID1000 single-link0644; directories UID1000 mode0755; root exact initial identity; expected links only; same-device objects, exact regular/directory/link sets. Hidden regular files under dependency roots are not excluded. Retained asset/core evidence must independently match actual bound files.

Child and host whole-stage watchers use nofollow/descriptor-anchored scans, covering temp/source/generated/core/dist leftovers, not just final assets. Thresholds:3GiB total,10,000regular files,5,000directories,5,000links,256MiB single. The child timer is supplemental. The independent host watcher uses a500ms scan timeout followed by250ms cadence, with bounded exact-container stop escalation; see V5-CONSOLIDATED-CORRECTION.md. Neither is a real-time guarantee. Initial source requires fresh observed8GiB free disk/5GiB available memory and records actual values; while active, either watcher fails if host available disk drops below a proposed2GiB reserve. These are admission/reserve observations, not preallocated space. Node latches the safety error, TERM/KILLs its child process group and skips output acceptance. The independent host latches failure, attempts a bounded exact-container pause to stop writes, then uses owned cleanup. Failed/unverified freeze stays explicit; no capture is promoted after a cap breach. Existing192MiB evidence,160MiB bundle,64MiB asset,10,000assets,4GiB RAM,2CPU,256PID,510s phase/1200s outer/45s cleanup budgets are not raised.

IMPORTANT STORAGE GAP: a durable bind is not the old tmpfs hard allocation ceiling. Watchers sample and can latch/stop on oversize but do not guarantee transient disk usage stays below3GiB. /work tmpfs remains3GiB, but stage now consumes host disk under the unchanged8GiB admission. No host quota or loop mount is established. Do not describe this as identical hard-cap enforcement. That topology/safety tradeoff needs an explicit decision before execution; no privileged quota/mount operation is proposed here.

## Cross-UID cleanup

Build tree is never mutated for cleanup until its paused/post-build-removal custody checkpoints complete. Failed builds may instead use an explicitly marked no-earned-custody cleanup-only path after exact build absence and ownership checks.

A separate nonce-owned cleanup-only container receives only the exact stage bind. Its fixed helper is supplied as pinned node argv, bounded exact metadata/top-level plan over stdin, no shell/product/npm imports. Rootfs readonly,networknone,UID1000,caps dropped,no-new-privileges,128MiB,0.25CPU,32PID, no daemon socket, no other host bind. It scans and validates the whole plan before unlinking any content, rejects foreign ownership/devices/cross-device/nested mount/path names, unlinks symlinks without following them, removes contents only, and keeps root/parent intact.

The pinned Node image has no established Python/openat helper. The JavaScript helper therefore anchors operations through its own Linux /proc/self/fd descriptors with leaf O_NOFOLLOW and stable directory descriptors. This is explicit and SOURCE/parse-only, not a measured substitute for native dirfd-relative syscalls. It needs focused review. No native toolchain/image expansion occurred.

Separate durable cleanup intent is written before acquire; ambiguous create reconciles only its exact nonce/name/image. All create/start/reap/remove operations share the original cleanup deadline, bounded CLI streams and explicit failures. Require normal helper exit0, not forced137, plus no OOM, exact cleanup nonce absence, same-root identity and host-confirmed empty stage before runner removes its own root. Custody is described at the two pre-cleanup checkpoints, followed by deliberate destruction, never final-tree equality after cleanup.

Fallback does not retry a previously attempted helper. It reconciles/removes its exact resource and requires recorded normal helper0 plus empty stage before success. If nonempty or helper result is unverified, cleanup stays blocked/residual. A first cleanup acquisition in fallback is possible only with no prior intent and time remaining in the recorded original cleanup budget. Read-only snapshot failure verification reserves30s for cleanup, rather than using the whole45s.

## Checks and unmeasured areas

All CJS parse-only and Python AST checks pass.18 synthetic local control checks cover mode/group precedence, private ancestor, root symlink rejection, foreign-UID rejection, live bounds and oversize latch. No product/dependency import, compiler, npm, Docker or DB process ran. Positive cross-UID behavior cannot be exercised on the local UID1001 account and remains unmeasured. The new bind topology, /proc/fd helper mechanism and cleanup time feasibility are unmeasured.

Earlier copied REVIEW/source-only test files describe v3/v4 history, not validation of this candidate. V5-CONSOLIDATED-CORRECTION.md, this document, control-only-tests.json, exact source diffs and refreshed SOURCE-PINS govern its current scope. MECHANISM-CHECK-PROPOSAL.md records unexecuted diagnostic cases. An acceptance decision or run admission cannot be inferred from file existence or parse success.

Official mechanism sources, fetched during preparation:
- https://docs.docker.com/reference/cli/docker/container/cp/ lists tmpfs copy limitations, consistent with v4 error but not proof of daemon internal cause.
- https://docs.docker.com/engine/storage/bind-mounts/ documents persistent host-visible build artifacts and bind inspection.
- https://docs.docker.com/reference/cli/docker/container/pause/ documents process freezing.
