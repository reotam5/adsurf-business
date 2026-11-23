# AdSurf production debug access

Updated 2026-11-23 UTC. Owner authorization: Reo's authenticated iMessage on Nov 22, 2026 at 23:42 MST, message phonemsg-01M83J997VW9GQADTNKPQ551RV, granting production debugging access. This supplements the deploy-only SSH scope. It does not remove the PR and owner-merge release gate.

## Scope

Use production logs, container status/inspection and read-only application DB records to diagnose incidents. No paid AI calls. No arbitrary application data writes, account changes, service restarts, broad Docker cleanup, storage changes or direct deployment under this debug grant. Propose fixes through the bot PR workflow. Escalate any operation outside this scope.

## Connection

- SSH host: ssh.adsurf.store through Cloudflare Access, not the public IP.
- SSH user: adsurfdebug.
- Dedicated key: vault login `AdSurf production debug SSH (read-only)`.
- Cloudflare service token: existing vault item `Cloudflare Access service token (AdSurf SSH automation)`.
- Use cloudflared access ssh as ProxyCommand. Populate TUNNEL_SERVICE_TOKEN_ID and TUNNEL_SERVICE_TOKEN_SECRET only from private vault files. Never print them, put them in process arguments, screenshots, issue bodies or messages. Delete local copies after use.
- SSH key is forced to a root-owned command gateway. Forwarding, agent forwarding, PTY and arbitrary shell commands are disabled. The user has no Docker group membership. Existing deploy keys remain separate.

## Available commands

    ssh ... adsurfdebug@ssh.adsurf.store status
    ssh ... adsurfdebug@ssh.adsurf.store 'inspect api'
    ssh ... adsurfdebug@ssh.adsurf.store 'logs api 1h 500'
    ssh ... adsurfdebug@ssh.adsurf.store sql < query.sql

Services: api, worker, web, db, ingress. Log tail is limited to 10,000 lines; default 500. Inspect exposes container identity, state, image and restart count, not environment variables. Log masking is best effort, not a guarantee: inspect locally and redact before disclosure.

SQL uses `psql -X` as DB role adsurf_debug in production DB adsurf_current. The older adsurf database is not the current production application database. Queries arrive over stdin and never execute in a shell. Backslash commands are rejected. Role has no password, no external connection path, no superuser, no role/schema/database creation, no replication or RLS bypass. Current grants cover SELECT on studio_node_runs, studio_workflows, studio_assets, studio_billing_quotes, studio_billing_tickets, studio_billing_ledger, chat_runs, chat_nodes, jobs and generations. Sensitive credential/auth tables are not granted. New table access requires deliberate review and a separate grant. Default read-only transaction, 15-second statement timeout, 2-second lock timeout, 20-second idle transaction timeout and 3-connection limit apply. Do not use production to run expensive exploratory queries.

Implementation: /usr/local/lib/adsurf-debug/debug.py, /usr/local/bin/adsurf-debug-entry, /etc/sudoers.d/adsurf-debug. Commands are logged to syslog as adsurf-debug. Access changes are the only mutations made during setup; no application rows or services were changed.

## Verification

On Nov 23 UTC, the dedicated SSH login read status, bounded API logs, container metadata and studio_node_runs. Database identity confirmed adsurf_current / adsurf_debug / default_transaction_read_only=on. An attempted DELETE with a false predicate was refused as read-only. INSERT, UPDATE, DELETE and schema CREATE privileges checked false. SELECT on admin_secrets was denied. Arbitrary exec command was refused.

## Seedream incident evidence

Three Seedream 5 Pro image-to-image runs on Nov 22 around 23:34 MST failed before task acceptance. Stored provider envelope code was 422 and the provider said the required quality field was missing. Latest run ID: 33995bd6-d822-490b-9dd8-e1ebd88333c2, created_at 2026-11-23 06:34:24.461626 UTC. Source: studio_node_runs.output -> capabilityRawV2. Node: n-82efc664-0742-42b6-9d6e-22c1f5643936. Workflow: 3bcf054e-bf90-43a9-86f7-7c54d19d6442. This was not a balance or rate-limit refusal. Fix and verification belong in a reviewed code PR, without paid provider calls.
