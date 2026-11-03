# DEV image retention (standing checklist)

Policy (user-set): keep the current DEV build plus ONE previous per component (api, web). Max 2 images each.

After every DEV deploy (compose up of dev-api/dev-web):
1. Confirm DEV healthy (containers Up, prod 200).
2. Run `scripts/dev-retain-images.sh` (dry run). Read the list.
3. Check each listed tag's sha is on origin (`git branch -r --contains <sha>`).
4. Run `scripts/dev-retain-images.sh --apply` once.
5. Record free disk (`df -h /`). A build peaks near 4.5G; do not build under ~6G free. Do not prune build cache blindly.

Never touch: volumes, DBs, prod images, prod baseline, backups, worker/migrate/studio-render images (retained by image ID even when aliased), or any image used by a container. No unattended/cron prune.
