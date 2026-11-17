# Isolated synthetic recovery bootstrap

No credentials, data records, account operations or deployment. Use a new disposable PostgreSQL14 database reachable only inside the isolated Docker project. HIS owns container/image/revision custody, old termination, transition timing, receiver and cleanup.

## Lineage and proof limits

- qualified-schema-only.sql is a schema-only pg_dump of the already-qualified disposable del_recovery_v7 database, PostgreSQL14.24. No table records are included. That database cloned del_v5_exact: generated72 shipped Drizzle tables plus actual shipped migrations/initializers. This is a reusable fixture schema, NOT a production schema snapshot or a migration acceptance claim.
- original-schema-generator.mts preserves how the initial shipped Drizzle SQL was generated. Historical accepted test sources/results are included unchanged, with their original local paths. Adapt routing paths only; do not describe rerouted code as original runtime custody.
- seed-synthetic.mjs is newly packaged from those accepted fixture SQL statements and canonical grant setup. It is not newly executed proof. It refuses any nonempty user table. It seeds a completedLLMreceipt+terminalintent+expiredclaim and an actual candidate canonical invoice grant before stale replay marker. It creates only synthetic records. No schema is invented by this seed.
- mock-readonly-preload.mjs is a newly packaged test seam, not previously qualified direct-entry proof. It loads the candidate's existing development clone Stripe mock, replaces only its provider methods in memory to permit the fixture subscription read and deny other methods, denies fetch, writes categorical call counts at exit. It does not edit product files. HIS must validate this seam in the bounded Docker run. Network isolation is the final no-egress barrier, not this JS seam alone.
- Existing accepted direct-entry proof was no eligible invoice / terminal needs_review only. Existing eligible invoice tests used dependency injection into the exported pass, not the direct entry. The supplied new preload is intended to close that distinction transparently, not hide it.

## Setup

Candidate must already be built from the composed source, with retained dependencies and runtime data/disposable_email_blocklist.conf present relative to apps/api. No new install or package change is requested here.

Use psql14 or newer to restore qualified-schema-only.sql into a NEW EMPTY database. The dump uses current pg_dump restrict/unrestrict meta commands. A sufficiently recent patched PostgreSQL14 client supports them. Do not restore into any shared, production or reused database.

Runtime environment for all commands:

```
NODE_ENV=development
ENV_FILE=/dev/null
TZ=UTC
STUDIO_RECOVERY_ONLY=1
STUDIO_BACKGROUND_ENABLED=0
STUDIO_BILLING_EFFECTS_ENABLED=false
STUDIO_RELEASE_ID=<actual candidate lower40hex commit>
DEL_SYNTHETIC_BOOTSTRAP=1
STUDIO_MCP_CLONE=1
STUDIO_STRIPE_MOCK_LOCAL=1
CANDIDATE_API_ROOT=<absolute candidate apps/api>
DATABASE_URL=<isolated PostgreSQL URL only>
DEL_MOCK_FIXTURE_FILE=/tmp/del-recovery-fixture.json
DEL_PROVIDER_RECEIPT_FILE=/tmp/del-provider-receipt.json
```

Use DATABASE_URL with the actual isolated service host. The previous Unix-socket tests used PGHOST/PGPORT/PGUSER separately; they are not required in Docker. Database and process timezone UTC. STUDIO_RELEASE_ID must be the actual candidate identity, not the all-a synthetic placeholder used in historical unit qualification.

From candidate apps/api:

1. `node <packet>/seed-synthetic.mjs`
2. `node --import <packet>/mock-readonly-preload.mjs dist/recovery-only.js`
3. Run the same actual direct entry once more to establish no duplicate settlement/publication.

Expected first summary: blockedfalse; llm attempted1/completed1; invoice attempted1/completed1; no failures/conflicts/remaining. Second pass attempted0 in both. Query using the fixture JSON identifiers, not guessed names: canonical invoice ledger grant count1 amount100; sale credit period1; LLM debit_generation count1 amount-1; ticketsettled1; workflow output_epoch1; run succeeded with receipt retained. Provider receipt forbiddenCalls0; subscription reads permitted. Fixture JSON contains synthetic IDs only.

For a fresh invoice-claim transition use the accepted fresh-claim-test.mjs logic: fresh owned replaying remains unclaimed and blocks, expire fixture claim only, then recover; unassociated replaying remains retained-visible. Do not forceclaim a real lease or sleep past a production timeout. HIS chooses the minimal included scenario budget; this packet does not request broad suite reruns.

## Ownership and activation

No API/worker normal execution-loop configuration changes in this packet. Normal API nonLLM polling/compose/billing ownership remains intact. Recovery entry imports no server/worker timer entry and invokes only the existing bounded recovery functions. No new task dispatch, provider create/resend, or live activation is authorized. Terminal quarantined unknown is reported, not falsely completed and not alone blocking. Failed finalization, true integrity conflicts and unresolved owned claims remain blocking.
