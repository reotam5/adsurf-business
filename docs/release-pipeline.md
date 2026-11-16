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

A mocked receiver rehearsal checks success, failed-health rollback to immutable prior image IDs, schema rejection, compose preflight rejection and the disabled gate. The exact API/web archives have also been imported and verified on the production host without running them. Before switching API/web, validate compose and retain the previous compose and immutable image IDs. Check the actual container image IDs, public API health and web response after switching. A failure restores the prior compose and API/web images and checks health again. Preserve the release result and manifest. Never remove old images while they are the current or rollback target.

Image rollback does not undo database writes or external effects. The first pipeline does not change schema, provider credentials, user settings or worker configuration. Paid generation, checkout, refunds and payouts are not deployment smoke tests.

## Local use

Use the same source commit and Docker targets as CI. Local credentials/data remain local, and billing remains in TEST mode. A dirty source tree or a separately mounted compiled directory is not a reproducible release. `scripts/release/build.sh` rejects a dirty checkout. The existing local work and isolated review candidates are preserved until the baseline is aligned and verified through the normal local entrypoint.
