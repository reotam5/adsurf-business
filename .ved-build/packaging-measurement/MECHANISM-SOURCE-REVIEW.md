Narrow correction: mechanism-budget.py and fixture now separate450s work deadline from original600s total, reserving150s for teardown. New cases require100s remaining work. Normal CLI/waits/helper phases use work deadline; finally uses original total, allows at most one not-yet-attempted45s helper ending by total-minus15s, with15s for bounded export. Every export loop/copy checks total budget. Tiny shared-policy simulated work expiry rejects work/admission but shows150s teardown and one45s helper remain. No overall extension or helper retry. Proposed workflow activation diff/set are attached in this packet, based on clean local HEAD afd3b6440c6c5937bda21dd996887fe492d5c942. They replace exactly private-ved-asr-build.yml; ci.yml/release.yml are unchanged. Revalidate current remote/worktree before any separately admitted push. Parent-error remains synthetic ordering with real watchdog plus source review of production finally, not execution of production finally.

# Finite mechanism fixture, source-review handoff

Not executed or admitted. No push or diagnostic run. This packet proposes only a small synthetic diagnostic before any new normal packaging attempt. Historical v3/v4 failures and exact dual/six reference comparison are unchanged.

## Two production-source corrections

outer-packaging.py failure-finally now retains the independent watcher while reconciling/removing exact build nonce resources. Only verified full nonce absence permits requesting watcher closeout. If removal is unverified, it leaves the watcher active and reports a cleanup blocker rather than stopping monitoring. Its original phase deadline still causes bounded exact-container pause/kill attempts. Redundant synchronous main-loop live_bounds is removed; the independent process is the safety authority.

Cleanup now has one50000-entry/depth128 work policy, separate from unchanged build limits. Host top-level enumeration uses scandir and checks deadline/count/name-byte bounds as entries arrive. Helper enumeration uses opendir/read one entry at a time and checks a shared50000-entry budget before adding each name, across the complete traversal. A separate removal-phase budget has the same bound.1001 top-level leaves fit. Names are compared in UTF-8 order; unsafe numeric root identities fail closed.64MiB heap/128MiB container still bound memory; actual time/memory feasibility is not inferred from source.

custody-gate.py factors the final no-latch/normal-watchdog/provisional-checkpoint predicate so the synthetic late-latch test calls the same production promotion gate. It neither grants custody nor changes the exact output comparison.

## Executable source

- mechanism-fixture.py: finite host launcher,600s overall deadline, ten sequential synthetic cases. No product/npm/compiler/application/database/provider imports or calls. Image retrieval is one digest-pinned docker pull, at most60s, with no retry; all containers have network none.
- mechanism-tree.cjs: ordinary direct-bind tree, failed-layout tree, controlled live pulse writer and actual matching-group negative case. Largest data object is one sparse268435457B logical file with at most1MiB allocated.1001 empty leaves are the largest real entry fixture. Live pulse writer stops itself after15s.
- mechanism-watchdog-entry.py: test-only wrapper around the unmodified production watchdog. Only explicit test-marker conditions simulate low statvfs reserve, a scan taking over500ms, or a late host failure. Real Docker pause/kill/inspect and timings are still exercised. Actual preflight statvfs access is separate and not mocked.
- mechanism-policy.cjs: exact single-line production cleanupBudget function is inserted from the pinned helper, then tested on small numeric50000/50001 and128/129 controls, plus1001 and invalid inputs. No50001-leaf or depth129 filesystem tree, intentional stranded paths or real space/inode exhaustion.
- mechanism-workflow.yml: proposed diagnostic-only replacement for the branch's active measurement workflow during a separately admitted diagnostic commit. It must REPLACE that workflow, never be installed alongside the full-packaging push trigger. Current workflow.yml still describes the unadmitted full packaging candidate and must not execute during a synthetic-only diagnostic. No source was installed or pushed.

## Cases and limits

1. Ordinary UID1000 direct-bind enumeration/write under UID1001:GID1001 private0700 parent and0757 stage; /private ancestor traversal must be denied. Exact post-removal metadata plan and production helper must finish normal0/no OOM, exact cleanup nonce absent, same-root empty and runner rmdir.
2. Failed layout: UID1000-owned0700 temp directory, unknown leaf symlink, sparse file above256MiB and1001 top-level leaves. Host0700 traversal must fail; helper must clean without reading file contents. Sparse logical/allocated size is recorded. No build byte limit increases.
3. Actual matching-group denial using a synthetic-only container group1001, never changing host or normal build groups. A write must fail under0757 group precedence.
4. Synthetic low reserve and scan-timeout cases, each against a real isolated pulse writer. Require first good sample before writer start, host latch before stop, actual paused/stopped state and measured stop details.
5. Synthetic ready/success and provisional checkpoint followed by late latch. Shared production promotion gate must reject even when supplied a normal watchdog status, because the host latch remains. No earned flag persists.
6. Unrelated parent exception with a real live writer: watcher must remain alive with no stop request through exact writer removal/nonce absence, then close normally. This exercises the corrected failure-finally ordering; it is not a full packaging run.
7. Already-expired helper and disallowed helper-group inputs must exit1 before stdin/content mutation; no retry. Stage stays empty and its runner-owned root is removed. These are guard tests, not a claimed measurement of long-running deadline exhaustion.
8. Small exact production count/depth predicates, not resource-exhaustion trees.

Synthetic containers are bounded to128MiB RAM/swap,0.25CPU,32PIDs,64MiB Node heap, read-only rootfs, no network/capabilities/new privileges/logging, exact verified stage/private-parent binds and fixed Node argv. At most ten writer/control containers and eight production cleanup containers, sequentially, no parallel pool. Each production cleanup uses its original45s deadline and one helper attempt, with its own fsynced intent and exact-label reconciliation. All Docker command streams have64KiB observed polling caps and finite timeouts; production helper streams keep their existing1MiB retained caps. These are bounded detection/truncation policies, not atomic write quotas.

The source records actual host UID/GID and supplemental groups, without changing them; fixture requires UID/GID1001 but does not assume the host has only one supplemental group. Build/helper remain exact1000:[1000]. The full packaging candidate still has its existing stricter host-group assertion; an observed mismatch would need source review before any full attempt, not a group/privilege change.

Fresh actual DockerRootDir path stat/statvfs access is mandatory. Fixture and Docker-data observations need8GiB free and120000 free inodes; this diagnostic admission is stricter than the normal65536 reserve, not a build threshold change. An inaccessible daemon path remains a documented preflight blocker, never permission to elevate privileges or guess equivalence.

## Failure, cleanup and transport

Intent with exact name/nonce/image is fsynced before each create. Exact full ID and security/resources/mounts are checked before start. Ambiguous creates reconcile only their recorded nonce. Watchdog remains active until exact writer absence in normal/failure closeout; failed removal or watcher reap retains explicit resource/PID status. A single cleanup helper attempt per stage is allowed. No chmod/chown, privilege change, second helper, larger cleanup budget or broad tree-delete fallback.

Unexpected residuals fail the diagnostic; source names exact paths/IDs and never reports clean completion. No residual is deliberately created by a test. Production helper intents/receipts provide reconciliation evidence if launcher teardown itself is interrupted; the proposed external timeout sends TERM at620s and KILL ten seconds later, job ceiling12minutes. Kernel/daemon stalls can still leave unverified state, which cannot earn a pass.

Transport contains only bounded UID1001 single-link regular host receipts/CLI streams from explicit evidence roots, never stage trees or followed symlinks. Single file8MiB,4096 files,64MiB total; manifest hashes copied bytes. Workflow uploads only each fixture's transport directory. Raw private0700/sparse trees are not artifact sources. CLI stdout/receipt paths identify outcomes; no test result exists yet.

Only static AST/CJS parsing and the pre-existing local modeled controls have run. Actual UID/proc-fd behavior, DockerRootDir access, watcher stop timings and cleanup feasibility remain unmeasured until a separately admitted diagnostic completes and is independently reviewed. Success would support deciding on one new normal packaging attempt, not admit it automatically.
