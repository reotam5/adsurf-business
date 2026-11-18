# Next finite normal-web packaging proposal

SOURCE ONLY, NOT ADMITTED. This proposal does not activate a workflow, push a branch, start a build or grant an automatic attempt. Main routes this exact archive for independent review. Earlier v3/v4 packaging and diagnostic attempts1/2 remain failed.

## Narrow change

Only executable-source change: outer-packaging.py records effective host UID, GID and the complete supplementary-group list into the packaging report and durable owner ledger at the existing durable-stage admission checkpoint. Effective UID/GID must still both equal1001. The unsupported singleton supplementary-group assertion is removed. The host's groups are observed, not edited, mapped, dropped or expanded. No sudo, capabilities, setgroups or alternate host identity is introduced.

The third diagnostic observed UID/GID1001 and supplementary groups[4,100,113,999,1001]. This list is evidence of that runner, not a portable group allowlist. Host group membership does not replace any ownership/mode/inode/device/FD check. The private parent is still runner-owned0700, direct stage initially0757, and the child and cleanup helper still require UID/GID/groups1000:[1000], with the stage GID excluded. Their exact security/mount checks are unchanged. The existing owner fsync after stage creation persists the host-identity record before compiler acquisition. Earlier failures before this checkpoint do not gain a host-identity claim.

## Settled mechanism findings, no replay

Third synthetic run:
https://github.com/reotam5/adsurf-business/actions/runs/44352171191
Artifact:
https://github.com/reotam5/adsurf-business/actions/runs/44352171191/artifacts/14449505795
Raw ZIP SHA256 f37712ef10ac224a015f7a0044a133eb5ef029abb6162ddace04df09d81261f6,339220B,341pins/342entries.

The measured scope is direct-bind cross-UID permission behavior, six normal0 cleanup helpers with exact absence/empty-root removal, failed-layout cleanup, real watchdog pause under simulated reserve/scan/late-latch controls, shared final-gate rejection, and bounded empty-root/numeric guards. Ordinary fixture success is helper/proc-fd success-plan exercise only. It does not establish complete product frozen custody. Parent-error is synthetic ordering using the production watcher, not execution of the production outer finally. Kill fallback, timed-out CLI reaping escalation and real filesystem/count exhaustion are not measured. No synthetic replay is proposed.

## Unchanged packaging acceptance

- Actual normal npm must finish0 using the original argv, cwd, scripts, config, source and dependencies. Container forced termination is separately labeled and never recast as normal compiler exit.
- Exact actual-normal1318-file vector07f61dde58ad10789419b08353f68616b6b85e4d1a86af7f53749122ef1b62f7, strict1312 non-six rows and the six separately pinned fulltext pairs remain mandatory. Strict vector44e247122317f3b2cea337f3413da6e0e9f93a9777d92651b880e6a9439c0721 is not substituted for actual normal output. No normalization or new allowed differences.
- Require verified exact container pause and complete actual bound-stage measurement, never resume, force removal, full nonce absence, complete same-stage post-removal equality, clean normal0 watcher closeout with no late storage latch, all retained package/phase/output checks, and only then earned custody. Input-snapshot equality is separate and cannot repair output failure.
- Success cleanup happens after both complete custody checkpoints; failed-build cleanup earns none. Require exact helper normal0/noOOM, no nonce, unchanged empty root and runner removal. No retry or cleanup bypass.
- limits.json, full workflow.yml, all build/helper/watchdog/custody/output code other than the narrow host assertion are byte-identical to the reviewed diagnostic source baseline. Package510s, outer1200s, host watchdog1260s, external1320s, cleanup45s;4GiB/2CPU/256PID;192MiB evidence/160MiB bundle/64MiB asset/10000assets stay fixed.
- Stage3GiB/10000regulars/5000directories/5000links/256MiB single are sampled limits, not a host hard quota. Fresh8GiB free-space admission,2GiB/65536inode reserves,500ms scan and250ms interscan remain. Pause/kill latency is not a real-time guarantee and other host writers are not proven absent. No privileged quota/mount change.
- Runtime, application, DB, provider, paid calls and build-read/import/native closure remain outside this packaging proposal.

## Admission and handoff

If independently accepted, main must separately admit one finite packaging run, including its sampled-not-hard-cap tradeoff. Before any push, revalidate exact remote branch/head, pending commit and entire workflow set, unchanged main, zero-spend/billing gates, accepted input/source/control pins and all original resource limits. Activate only the existing branch-scoped workflow slot. Bot branch/PR only; Reo reviews and merges. No automatic run or automatic retry follows from this archive or parse tests.

The source-local regression exercises the changed admission statements via AST extraction, including observed host groups, singleton and empty kernel-group lists, wrong identities, durable report linkage, and source-baseline byte checks. It does not run outer-packaging.py, Docker, npm, product imports or compiler. Historical documents are retained unchanged for evidence; this proposal is the current scope note where they describe the synthetic mechanisms as unmeasured.
