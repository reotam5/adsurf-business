# Near-cap qualification plan, not authorized to run on DEV yet

Target requirement unchanged: 512 MiB (536870912 B) output cap. Proposed API total cgroup limit 768 MiB (805306368 B), not a measured budget. Prior small qualification used 256 MiB limit only. Current image Node22.23.4 and SDK3.1153.0. Local SDK3.1152.0 wire test does not replace installed runtime qualification.

## Disk admission by actual participants

Latest observed available5636108288B. Required untouched reserve4294967296B. Slack1341140992B before test. Output on API workspace536870912B plus probe spool536870912B leaves267399168B for ALL fixture objects/DB/WAL/logs/SDK scratch/other activity. Stored third copy536870912B would breach reserve by269471744B. Therefore a full 512MiB API+probe+stored-local-fixture test is BLOCKED on DEV. Hash-discard avoids third copy but is not stored-object proof and cannot satisfy this qualification alone. No loop/sparse trick changes physical worst-case requirement. No quota prevents unrelated writers consuming slack.

CORRECTION21:19: actual supervisor retains its result until ACK. Broker result536870912B + API fetched536870912B + separate probe spool536870912B =1610612736B even with remoteR2, breaching reserve by269471744B. Local object store would add a FOURTH copy and breach by806342656B. Thus remoteR2 does NOT remove the third-host-copy blocker. No large run is permitted under this budget. Probe marker/state, Docker json logs, DB/WAL, SDK hidden scratch and concurrent host writes have no measured bound. Before any such test, measure actual baseline/participant allocations and require the reserve PLUS measured worst-case margin and a pressure monitor. Do not describe 267MB slack as safe. No host nearcap until review approves a concrete budget.

## Memory accounting

Current inspectMediaBytes copied whole buffer:512MiB original+512MiB adaptercopy=1073741824B known payload alone, exceeding768MiB cgroup805306368B. Do not run an intentional OOM to rediscover this. Dormant streaming-file candidate removes those payload copies for compose output only. Byte uploads and generated provider downloads still have their earlier memory semantics and remain separately unqualified.

Streaming nearcap participants need separately measured API cgroup, API process RSS/HWM and splitanon/file, host probe supervisor,256MiB probe child, local fixture if any, host MemAvailable. Shared file pages can be RSS-visible but charged elsewhere. Sum of per-process RSS double-counts shared pages; container memory.peak is charged memory, not equivalent to RSS. Report both, never subtract speculatively. Existing small streampublication API cgroup peak35037184B vsRSS~84.5MB, breakdown shows~57.7MBfile-backedRSS, not a scope mixup. Host memory reserve1GiB PLUS candidate API768MiB plus probe child256MiB plus measured supervisors/fixture is a minimum preflight, not universal concurrency capacity.

## Safety gates

- No new paid calls, generation credits, prod, resources, cap reductions, reserve reductions, or blind larger-cgroup OOM retry.
- Actual source/SDK/image pins. Exact guarded workspaceflags/noexec/nosuid/nodev and maintenance inode. Manual starts remain outside managed exclusion.
- Full digest pass + probe stream digest pass + PUT stream digest pass are three output reads. Probe adds host spool write/read. Count I/O and elapsed; preserve150s probe/120sPUT deadlines and60sheartbeat.
- Stop before source job if preflight cannot cover worst case. Pressure observer must have a hard route to abort API signal/stop own fixture and then prove host/probe quiescence before deleting any exact owned path.
- Abort on host available below reserve+remaining admitted writes+measured margin, MemAvailable below approved reserve, cgroup pressure threshold, throttling or timeout. Once abort occurs, inspect outstanding PUT and broker state; no claim that abort makes a remote write absent.
- Record exact own IDs, exit/OOM flags, bytes/hash/metadata/manifest, stored readback, cleanup/HEADabsent. Never delete another user's path.

## Next goal serving choice

Continue source-only streaming prep and small stored installed-runtime proof (done). Full-sized nearcap is blocked on current host disk even with remote store: the retained broker result is the third simultaneous host copy. A new no-third-copy architecture would need separate design/review, not a sparse workaround. Full max-input2GiB+output512MiB+reserve4GiB still requires6.5GiB, impossible at~5.25GiB free. Do not alter user requirements to hide this. Prepare for an explicitly approved capacity decision if required.
