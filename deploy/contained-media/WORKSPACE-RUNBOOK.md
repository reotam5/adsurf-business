# Workspace candidate: activation still blocked

The 4 GiB host disk reserve + 2 GiB maximum input + 512 MiB output needs 6.5 GiB free before a maximum-profile new job. Host free ~5.25 GiB does not fit. The new guard must refuse that profile. Small-result proof is not universal capacity completion. Shared disk statfs is TOCTOU: unrelated Docker/DB/log writes can consume space after a check. No hard quota guarantee exists.

Online age-only orphan sweep is disabled. Offline cleanup candidate requires stopped exact API image/incarnation, no other live API with DEV service labels, free host lease, root immutable configuration and exact owned UUID directories with lstat and symlink-resistant rmtree. Candidate wrapper holds an exclusive maintenance lock. Candidate managed starts acquire a shared lock on the same persistent inode before exec. This only protects managed starts: manual entrypoint overrides bypass it, and exact installed/live identity validation is still pending. Do not claim automatic reclaim. Partial cleanup failures must stop, list which exact owned directories were removed and which remain, and retain the evidence. Never reset retries or delete foreign/symlink entries.

Runbook image pin must be reviewed and refreshed with every candidate rollout. Installed config must never be relaxed to follow mutable paths. No API start while offline cleanup runs. Candidate FD9 startup enforces the shared lock for managed starts only. The active API does not yet use it. Never replace the persistent lock inode.

Writable /tmp has NOT been applied to the active API. New source is not committed or deployed. Actual guards and small tests are candidates only. No reboot persistence or recovery autostart is qualified. No standing operator alert transport exists.

## Managed signal behavior

The final proposed API override must use init:true plus FD9 shared-lock shell then exec the unchanged Node entrypoint. Docker init forwards SIGTERM; isolated test stopped in0.234s/exit143, which is termination, not app drain. Any compose-enabled API stop can leave a stale owner, partial.fetch-tmp or in-flight PUT: after exact process/host quiescence, use checked reconciliation/offline cleanup, never assume graceful rollback. FD9 can be inherited by children, causing cleanup to remain blocked until they exit; this is fail-safe and requires inspection, not deleting/replacing the lock.
