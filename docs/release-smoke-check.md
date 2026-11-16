# Reviewed release smoke check

Refs #8.

This documentation-only sample exercises the automatic production pipeline when
Reo reviews and merges its PR. It changes no app behavior, release configuration,
schema, billing logic or runtime settings. Merge remains the release trigger.

The reviewed archive verifier is installed with SHA256:
`fdad7e5b367b045b53f6f30b7b7c3b47daf3b721ba6148cbb346054454d2f35d`.
Its checks passed against an earlier failed release bundle. That is not proof of
a completed production release.

## Post-merge acceptance

- [ ] The automatic build and deploy finish successfully for this merged revision.
- [ ] The running API and web images match the merged revision.
- [ ] Public health, login and a safe smoke path pass without paid generation.
- [ ] The observed release result and remaining limitations are recorded on #8.

PR checks or a merge alone do not complete this checklist. Do not remove replay
markers, bypass review, or dispatch a separate release to make the result pass.
