# Current RCV revision (not installed)

Base: actual integrated dirty-source snapshot at HEAD9619f3d, including SCK and THM tooltip. Only exact owned delta is for later HIS integration. No shared source edits or restarts have occurred.

- All sync LLM calls are worker-only. API cycles do not wait for chat. A controlled old API drain plus additive claim migration is mandatory before worker startup. Old in-flight legacy rows must not be guessed as safe to overlap.
- Generic response budget defaults to15minutes, configurable10000..900000ms, validated once at module load before claims/network. This is an operational cap, NOT a provider duration guarantee. Worker drain is budget+60seconds, compose stop grace1020seconds. Forced kill can still lose an unreceived body.
- Unknown responses are recovery_required, not failed/running forever. No silent redispatch. Error explains provider may still finish, billing not confirmed and an explicit rerun is a separate potentially paid generation. Retain audit records, block workflow deletion while review is outstanding, do not block unrelated editing/canvas runs.
- Completed nonpublishable chat responses retain partial bytes and token evidence under a distinct receipt state, never published as a successful answer. Missing terminal evidence remains unknown.
- Completion receipt persists before settlement. Claims/advisory fences, workflow→run publication lock order and no downstream invalidation remain. Invalid config fails before dispatch. No provider response-body retrieval API is assumed.
- Root Dockerfile was separately captured and adds the required explicit COPY for rcv-claim-migration.sql in studio-migrate. No new dependency/package or unrelated registry change.

Fresh proof so far: API/Web TS checks, actual Node22 bounded API emit, provider terminal matrix. Real193s response via real Kie adapter/internal HTTP mock survived API restart and completed194.75s once on pre-final runtime; full token usage final-revision193s run is in progress. No paid calls, real secrets, user data or real financial mutations.

Still required: final193s + transport/crash/receipt/fencing + graceful-stop proof, authenticated current-revision UI pixels, migration/packaging closure and independent review before coordinated installation.

## Fresh completion and fault proof (2026-11-09, mocks only)
- Real Kie adapter and internal HTTP provider:193seconds response twice, final runtime194.81seconds, exactlyoneMOCK debit; API restart and workerSIGTERM at91s preserved original response; worker exited0 afterdrain.
- Actual transport connection close -> recovery_required/pending_usage/0charge, no resend.
- SIGKILL before receipt -> naturalclaim expiry/review-required/0charge. SIGKILL after committedreceipt whileticketlocked -> same receipt recovered after naturalexpiry, oneMOCKdebit, no new dispatch.
- Two128MiB workers: exactlyoneproviderdispatch/debit for a20secondcase; liveclaim forcedexpired -> oldcompletion fenced, recovery_required/outputNULL, no resend.
- Actual normal sign-up/sign-in and workflow/quote/run -> provider incomplete response -> durableprivatepartial+usage, recovery_required/pending_usage/0charge. NormalVite UI shows review-required, no busyspinner, explicitno-autoresend/reruncostwarning, no partialpublishedtext. Screenshot inspected. Vite512retry needed after256OOM; staticbrandasset omitted from proof snapshot, not sharedapp regression.
- ActualdevDB privateRAMcopy additive migration twice: all53tables preexistingrowcounts/canonicalhashes unchanged; no dispatch on copiedrows; copy deleted, only redacted hashes retained.
- No paid call, real financialmutation, sharedsourcewrite/restart or live migration. Remaining installgates: HIS exclusiveintegration and freshsourceparity, actualbuild-context/migratorclosure, oldAPIqueued/runningzero underadmissiongate/full drain, updatedAPI+nonwatchworker/directDB preflight/readiness/queued-age verification before release.
