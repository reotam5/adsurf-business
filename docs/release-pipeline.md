# Reviewed releases

Work on a feature branch. The repository-scoped GitHub App pushes the branch and opens a PR. Reo reviews the diff and approves it after `release-checks` passes, then merges. Neither the bot nor automation approves or merges a PR. Main requires an up-to-date branch, code-owner review and approval after the last push; administrators cannot bypass those rules.

## Bootstrap is not a release

The first PR restores the production source baseline and adds the pipeline. It does not make old main a production release. `RELEASE_PIPELINE_ENABLED` stays unset during setup. Its first merge must leave production untouched. After the reviewed bootstrap, credential validation and rollback rehearsal, an operator enables the root-owned server gate and repository variable once. This does not run a setup release. Every later reviewed main merge then deploys automatically, without a per-release manual approval gate. No manual dispatch release is provided.

## What is released

The initial automatic release updates API and web only. Both images are built from the exact merged commit for linux/amd64, revision-labelled, bundled with image IDs and SHA-256 checksums, and retained as a one-day GitHub artifact. Existing database, media, credentials, environment settings, worker 2838, native render helpers and contained-media services stay in place. This is deliberate, not full-system deployment coverage. Worker or database changes need a separately reviewed extension before they can ship through this pipeline.

The server checks the existing VED and billing migration journal hashes. It never applies migrations automatically. An incompatible schema fails before a service change. A future migration needs an explicit, reviewed migration and backup plan; database rollback is not implied by image rollback.

## Deployment boundary

Only the main `release.yml` workflow in the production environment can obtain usable deployment identity. The existing Cloudflare Access SSH application uses a dedicated service token, without opening a public SSH port. An environment-scoped SSH key has a forced command, no shell, no forwarding, no PTY and no file-transfer access. The server also verifies GitHub's signed, short-lived OIDC identity for the repository, main branch, exact workflow, commit, environment and archive checksum. The deploy job downloads data only; it does not check out or execute repository scripts while holding deployment credentials.

The root-owned server receiver accepts only a fixed command and a bounded archive containing `manifest.json`, `api.tar.gz` and `web.tar.gz`. It rejects traversal, links, unexpected image tags, wrong checksums and revision labels. Docker config and OCI manifest identity are both checked so legacy and containerd image stores agree. Low-privilege validate mode inspects the bundle but cannot load images. A signed deployment run attempt is single-use and its identity must be less than five minutes old. Deployment is disabled on the server until an operator explicitly enables it. The bot App is not a branch-protection bypass actor. Private App keys are kept outside the repository, and no production service credentials are copied to GitHub.

## Verification and rollback

A mocked receiver rehearsal checks success, failed-health rollback to immutable prior image IDs, schema rejection, compose preflight rejection and the disabled gate. The exact API/web archives have also been imported and verified on the production host without running them. Before switching API/web, validate compose and retain the previous compose and immutable image IDs. Check the actual container image IDs, public API health and web response after switching. A failure restores the prior compose and API/web images and checks health again. Preserve the release result and manifest. Cleanup never removes current serving images or any image referenced by a running or stopped container. The current images remain available for this deployment's failed-health rollback. Historical unused API/web images are not retained solely as rollback copies.

Image rollback does not undo database writes or external effects. The first pipeline does not change schema, provider credentials, user settings or worker configuration. Paid generation, checkout, refunds and payouts are not deployment smoke tests.

## Local use

Use the same source commit and Docker targets as CI. Local credentials/data remain local, and billing remains in TEST mode. A dirty source tree or a separately mounted compiled directory is not a reproducible release. `scripts/release/build.sh` rejects a dirty checkout. The existing local work and isolated review candidates are preserved until the baseline is aligned and verified through the normal local entrypoint.

## Cleanup before receiving a deployment

Under the existing exclusive release lock, deploy mode reads the bounded identity token, requires the enabled gate, verifies the existing OIDC identity and atomically consumes the single-use run-attempt marker before any deletion. It then removes only unused old release API/web images and checks the existing 7 GiB free-space floor before receiving or loading the bundle. A cleanup or disk failure leaves that run attempt consumed; use a supported new workflow attempt, not the same identity or a manual deployment. Validate mode, including root rehearsal, does not clean images.

Candidates require exactly one `adsurf-release-api:<40-hex-commit>` or `adsurf-release-web:<40-hex-commit>` tag and matching revision plus this repository's source labels. Current and incoming commits, current manifest image IDs, all images referenced by any running or stopped container, and every compose service image remain protected. Missing or unreadable protection data fails closed. Dangling images, unknown ownership and multiple tags are retained. Each removal rechecks current metadata, compose, ownership and all container references, then runs non-force `docker image rm --no-prune` with the exact image ID. Removal failure stops the release. No parent-image prune, build-cache prune, container deletion, historical metadata deletion, database change or volume deletion is performed. The cleanup count and free bytes are reported without subprocess output.

## Updating the installed receiver

Merging this repository does not update the root-owned receiver. The deploy job deliberately executes no repository code while holding deployment credentials. The installed target is `/usr/local/lib/adsurf-release/server.py`, root:root mode 0700 inside a root:root 0700 directory. The exact reviewed `archive.py`, `manifest.py`, `generation_shutdown.py`, `legacy_transition.py`, `owned_release_job.py`, and `release_transaction.py` helpers must be installed in that same directory, root:root mode 0600. `archive.py` is unchanged; `manifest.py` and the four transition helpers are part of the same receiver update. The restricted deploy account can execute the receiver through its existing sudo rule but cannot install or modify it.

An authorized operator must separately install the exact reviewed, merged receiver source through an approved operator route. Before activation, verify the merged commit and file hash, the expected old installed hash, ownership/modes and each old and incoming helper hash, take the existing release lock, and replace the receiver plus its exact listed helper set atomically as one locked update while preserving root ownership and mode. Do not add an installer to the credential-bearing workflow, enlarge sudoers, or let an uploaded bundle replace the receiver. Verify the installed bytes and compile/import checks without executing a deployment, then release the lock. The operator route and its authorization must be settled before installation; this document does not grant either.

The first merge may still run against the old receiver and fail its disk floor. After verified receiver installation, a supported failed-job rerun of that same immutable artifact is the continuation, subject to fresh source, artifact, identity, space and concurrency checks. Do not rebuild a different artifact, manually deploy, or bypass the reviewed main-merge gate. A successful mocked test or repository merge alone is not evidence that cleanup is active on the host.

## DEL generation transition

The bundle still carries only API and web images. The worker uses the exact API image with `node dist/worker.js`. The manifest explicitly names predecessor schema verification, DEL installation and bounded recovery. There is no additional administrative SSH command or separate schema carrier. The GitHub reviewed-main merge and OIDC archive binding remain unchanged. Only the deploy job timeout changes to 90 minutes so a bounded drain and rollback can finish; the build job stays at 35 minutes.

Before cutover, the receiver verifies the VED and BIL predecessor journals. It saves exact previous API, web and worker image IDs and compose bytes. Normal API and worker generations must both pass executable identity and startup receipt preflight before either gets SIGTERM. Both are signaled first and share one 1020-second deadline. Exit 0 without matching shutdown receipt is never accepted. No forced kill is used for a normal generation.

The first transition has a separate, exact-image and entry-hash allowlist for the observed legacy API and worker. Legacy API is stopped first so public intake is unavailable, then worker. Each cold stop has a 1020-second Docker stop bound. These are terminal-state records with `drained: null`, not graceful-drain proof. Cold recovery can preserve only durable records, not unpersisted synchronous results. Unknown outcomes are retained without resend. The first rollout therefore needs an explicitly approved maintenance/cold-recovery window; this source change does not approve one.

Once both previous owners are terminal, the receiver runs the fixed DEL installer from the candidate API image with its apply gate, verifies the exact DEL journal hash, then runs the fixed recovery-only entry with background work and billing effects disabled, SQL UTC and full release ID. Each one-shot has durable pre-creation image, command, entrypoint, nonce and creation-time custody; its identity and terminal state are checked before exact-ID removal. All compose calls use the original project directory.

A recovery pass must contain exactly the expected lane and counter keys, integer counts, cap 1 through 10, and the same release. Failures, integrity conflicts, malformed summaries or disagreement between exit status and summary stop activation. Owned remaining work may be retried for at most 660 seconds and 64 passes. A fresh invoice lease remains blocking and is never force-claimed. Each pass and closure is persisted. Only a final `blocked: false` summary with zero remaining owned work allows candidate startup. Retained unknowns alone do not block.

Startup receipts prove generation identity, not readiness. Existing HTTP health checks still run. A failed candidate is drained before restoring previous images. For partial startup, an absent role or the exact already-terminal previous generation needs no invented new receipt; every candidate role that actually ran must supply its own normal shutdown proof. A candidate that exited without proof retains the transaction. An incomplete old drain, unconfirmed one-shot closure or wrong generation likewise retains the interlock and does not blindly start previous owners.

Retained transactions are operator recovery cases, not a bypass flag. The interlock names the exact transaction directory and its saved compose, inventory, custody and receipts. An authorized operator must establish exact-container terminal closure from those records, resolve missing evidence, and restore or continue the selected release under the same lock before clearing the interlock. Do not delete the marker and rerun blindly. No automatic timer resumes a failed transaction.

Repository merge alone cannot activate this receiver. Install and verify the reviewed helper set through the separately authorized operator route before a supported deployment rerun. No production signal, schema write, installation or deployment is part of source qualification.


## Docker-managed init custody

The observed production worker uses Docker `init: true`. Docker29.9.1 exposes its injected init mount as exactly `C /sbin` and `A /sbin/docker-init`; `docker cp` returns an empty regular-file mount placeholder, not executable bytes. These two diff records alone do not authorize a release. The receiver additionally requires strict boolean `HostConfig.Init`, the root-owned fixed host init binary and its reviewed SHA-256, plus the actual running PID1 executable hash, exact init wrapper arguments, one stable owned Node child and the unchanged executable mounts/environment checks. Any extra executable diff, different binary, wrapper, child or engine pin fails closed. The ordinary non-init NodePID1 path is unchanged.

Terminal inspection never starts an owner or executes inside it. A terminal init placeholder is not live executable proof: exact generation custody and app shutdown receipts remain mandatory, and legacy terminal records remain cold-termination records. An engine upgrade that changes the pinned init binary needs review before rollout, not a blanket `/sbin` exemption.
