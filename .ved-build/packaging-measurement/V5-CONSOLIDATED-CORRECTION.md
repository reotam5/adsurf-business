# Consolidated v5 source correction delta

Source only, no execution admission. This supersedes the watcher and failure-cleanup portions of the first v5 candidate2c4f806d82a1aef0753526489862a14fdd6f89df0fa640ba8524c405fbacc55f. Dual exact reference comparison remains unchanged and is not reopened.

## Independent storage watchdog

stage-watchdog.py is a distinct host Python process, scheduled independently of npm, Node and the outer Docker CLI wait. It begins and completes an initial good sample before the build writer is started. It inherits the outer host process group, so the existing host-wrapper process-group stop also covers it. Normal closeout requests a final sample and requires watchdog normal0 plus no host-only storage latch; otherwise no packaging/custody acceptance is promoted.

Each scan has a500ms SIGALRM and explicit monotonic deadline, nofollow descriptor traversal, opened root identity and child lstat-to-fstat dev/inode checks. Poll interval250ms follows the scan. These yield a designed observation window of up to750ms plus scheduling latency, not a guaranteed real-time limit. A missed/expired scan itself latches failure.

On detection the watchdog first writes a host-only failure latch outside the product writable mount. It uses the exact full container ID and the parent host-only inspection's name/image/nonce binding, then attempts Docker pause with750ms CLI timeout. If unverified/nonzero, it attempts exact-ID SIGKILL with750ms timeout. Final inspect has750ms timeout. CLI stdout/stderr are read incrementally with64KiB live caps, not unbounded communicate buffering. Each timed-out CLI gets SIGKILL and at most250ms bounded reap. The designed stop policy fits4s and begins at least4s before the original phase deadline. Actual measured detection-to-stop time and all unverified states are retained; daemon/kernel stalls are not turned into proof of stopped writers. Outer cleanup still handles the exact resource. A successful npm0/ready marker cannot clear the latch. Child timer remains supplemental.

The watcher checks whole-stage nominal3GiB,10000files,5000dirs,5000links,256MiB single plus global192MiB evidence and free space/inodes. It does not follow dependency links. All unexpected watcher failures latch and stop. No diagnostics or capture acceptance proceeds after the host latch.

## Filesystem facts and reserve policy

Immediately after reconstruction and before writer enablement, code obtains DockerRootDir through the daemon and records path/device/free bytes/free inodes for stage, evidence and Docker data. Stage must still have8GiB free at this fresh checkpoint. Each filesystem needs2GiB free and65536 available inodes. Device equality groups shared filesystems instead of counting the same free space repeatedly. All three paths' current reserves are sampled thereafter. Other container stage aliases are rejected, but background host/daemon/runner writers are not claimed absent; global free-space/inode monitoring is the safeguard against them.

This is detection-and-stop, NOT a hard filesystem quota or reserved capacity. Transient overshoot or exhaustion before detection remains possible. The source does not promise an aggregate write-rate bound. Existing hard single-file256MiB rlimit,4GiB memory,2CPU,256PID constraints remain. Prior measured product source is about109MB and prior core+assets97,370,262B, far below the nominal3GiB stage trigger, but they do not measure peak transient writes or the new stop latency. A practical safety decision must explicitly weigh those finite-build facts and the disposable runner, then inspect the new observations. No privileged quota/loop mount is added.

Official runner documentation fetched during this correction states standard non-single-CPU GitHub-hosted jobs use a fresh VM; this workflow uses ubuntu-latest, not ubuntu-slim or self-hosted. This supports disposable job scope, not proof of an isolated disk or no OS/daemon writers:
https://docs.github.com/en/actions/concepts/runners/github-hosted-runners
https://docs.github.com/en/actions/reference/runners/github-hosted-runners

## Failure-compatible cleanup

Failure cleanup no longer calls the final stage validator. Host checks only the exact private parent/root ownership and the exact top-level deletion plan; the UID1000 helper performs its own bounded metadata-only inventory under those top-level names. It can enumerate its own0700 temporary directories, unlink oversized regular files without reading/hash-loading content, and unlink owned leaf symlinks without trusting their targets. It does not require final0644/0755 modes, exact dependency layout, nominal3GiB or single-file build thresholds.

Cleanup work is separately bounded to50000 entries/depth128/original cleanup deadline and64MiB Node heap within128MiB container. This is a cleanup work ceiling, not a larger allowed build output. Exceeding it leaves explicit residual ownership. Foreign UID/GID/device, devices/nonregular objects, inaccessible directories, nested mounts or changed identities fail closed. Successful-build cleanup still first verifies the already-earned post-absence metadata; failed cleanup earns no custody.

Failed-build plan contains no complete nested tree or file bytes, only root/top-level data; inventory remains in bounded helper memory, avoiding a large new archive/tree/metadata plan when disk or inodes are low. Existing success plan is bounded8MiB. CLI output/receipts remain bounded and separate. Normal helper0, no OOM, exact helper absence, same-root emptiness and runner rmdir are still required. Fallback never starts a second helper for a prior intent and cannot claim normal helper success from forced137.

Every cleanup child-directory open now compares opened FD dev/inode/UID/GID against its pre-open lstat before traversal; removal rechecks identity too. Node uses explicitly reviewed Linux /proc/self/fd anchored operations with leaf O_NOFOLLOW rather than pretending to expose native openat. Positive cross-UID/proc-fd mechanisms remain unmeasured locally and must be exercised only under a separately reviewed finite attempt, not inferred from parsing.

## Frozen custody closure

Frozen stage checks reassert exact image/name/nonce, security/resource settings, Config User/Env/Entrypoint/Cmd and complete mount set against the initial checked container. The complete build nonce set must be empty immediately after force removal and again before recording measured checkpoints. Host safety latch prevents earned custody. Earned custody is persisted only after the watchdog closes cleanly and all package/phase/retained-output checks pass. No input-snapshot equality repairs an output failure.

18 synthetic local control/AST tests and CJS parse-only pass. New watcher/stop timing, actual filesystem configuration, positive UID1000 paths and failure cleanup are not executed or measured by these tests. Historical v3/v4 raw packets and results remain unchanged.
