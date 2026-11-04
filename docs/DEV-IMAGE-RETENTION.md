# DEV image retention

User policy, updated November 3, 2026: do not retain rollback application images.
Keep the running images and the in-progress replacement until that replacement
has been verified running. Then remove superseded images rather than retaining
a previous version. Reverting will require a rebuild.

After each staging deployment:
1. Verify the replacement containers, migration outcome, actual app flow and production health.
2. Run `scripts/dev-retain-images.sh` as a dry run and inspect exact candidates.
3. Set `CANDIDATE_TAG` if another build chain is in progress. Preserve that chain.
4. Run `scripts/dev-retain-images.sh --apply --replacement-verified` once.
5. Record actual available bytes from `df -B1 /` and container health.

The script applies only to SHA-tagged DEV api/web/worker/db-migrate images.
It protects all container-referenced image IDs and registered baseline images.
It never touches databases, volumes, backups, source, environment files,
production images, studio-render, dangling content or manual containerd leases.
No unattended pruning. Production superseded-image cleanup needs its own exact
reference check. Aliases of an active image do not represent extra disk copies.

The operational safe-build gate no longer requires KEEP_TAG or a rollback set.
Its disk threshold, source-backed protected baseline checks, serialized builds,
unique candidate tags and current/in-progress/container protections still apply.
No rollback policy change lowers capacity requirements or authorizes a build.
