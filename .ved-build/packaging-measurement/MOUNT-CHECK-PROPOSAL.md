# Narrow compiler mount-check proposal

SOURCE ONLY. No run or push admitted. v6 remains FAILED before compiler start. v6 retained the assertion message but not the two compiler inspections; an array-order-only explanation remains hypothetical. This proposal does not retroactively establish its cause or pass any prior run.

## Change

- Persist the complete initial compiler inspection to compiler-inspect-initial.json immediately after its successful inspect returns and before any compiler identity/config/mount assertions.
- Persist each complete fresh compiler inspection to distinct compiler-inspect-check-NN.json after its successful inspect returns and before identity/config/mount assertions. Normal production flow has four checks: initial admission, pre-pause, paused and post-capture still-paused. Exclusive writes and fsync prevent overwriting a failed pair. Failed/missing inspect cannot produce a fabricated inspection; its usual failure remains explicit.
- Compare Mounts as complete records keyed by unique absolute Destination. Reject duplicate destinations on either side, extra/missing mounts, or any field addition/removal/value drift. All fields including unknown fields remain in the comparison. Canonical JSON changes object-key order only; nested/list order and scalar type differences still fail. The only mount-list relaxation is record order. Exact container/config/security/group checks, exact stage source/RW/rprivate check, nested-mount denial and other-container alias rejection are unchanged.

No live Docker call or synthetic-mechanism replay is part of this source preparation. Source-local regressions use bounded literal mount records and fake read-only inspect data, exercise failure retention through extracted exact production functions, and parse all Python/CJS. They reject duplicates, additions/removals, each known-field mutation, unknown-field additions and scalar-type changes. The full original packaging limits, exact dual-reference outputs, complete paused/post-removal custody, clean no-latch gate and helper cleanup are byte-identical. Sampled3GiB is still not a hard quota; no new privilege, deadline, cap, retry, paid call or runtime/DB/provider work.

Proposal base is accepted aac572f36e2b263e87df0cd71304ac1d9c82f42a3d0d0c5478deb895b03a7e42. Current note supersedes stale historical source-only text only for this narrow change. mount-record-regression.py takes optional extracted BASELINE_DIR. Older host-groups-regression.py is retained historical evidence for the previous narrow delta and intentionally is not a new v7 all-source-equality test.

Independent source review and a separate main finite-run admission are required before execution. Fresh live branch/head/pending-commit/complete-workflow-set, input/source controls, unchanged main and zero-spend validation remain required. Bot branch/PR only; Reo merges. No execution is implied by passing local checks.
