# Billing readiness QA

The readiness suite uses its own loopback-only PostgreSQL container backed by tmpfs. It checks the container identity and refuses an existing schema before applying migrations. The runner removes that container when it exits.

## Fake-provider suite

From the repository root, run:

```sh
./scripts/run-billing-readiness-test.sh
```

This runs the deterministic Fastify/Postgres billing suite with a fake Stripe provider. It makes no Stripe API calls, live charges, or AI-provider calls. Docker and installed npm workspace dependencies are required.

## Guarded Stripe TEST suite

Set `ADSURF_STRIPE_TEST_ENV_FILE` to a local file containing Stripe TEST secret, publishable, and webhook keys. The wrapper reads that file without sourcing it, verifies the key prefixes (`sk_test_`, `pk_test_`, and `whsec_`), and forwards only those three values to the disposable runner.

To run the Stripe TEST Clock subscription, plan-change, failed-renewal, refund, and dispute cases without interactive Checkout:

```sh
ADSURF_STRIPE_TEST_ENV_FILE=/absolute/path/to/test-keys.env \
ADSURF_BILLING_QA_CLOCK_ONLY=1 \
node scripts/run-billing-readiness-stripe-test.mjs
```

To run the full Checkout journey, set `ADSURF_BILLING_QA_INTERACTIVE=1`. The runner prints a local embedded Checkout URL and waits up to 15 minutes for the operator to finish each TEST-only purchase. The fake-provider suite also runs before the Stripe cases.

Stripe TEST creates provider test objects. The suite cancels the test subscriptions it creates, uses no live keys, and does not move real funds. Its deterministic proration fixture can publish a temporary TEST-only price. Preserve each run's output with the candidate commit and issue evidence; do not treat a TEST result as proof of a deployed production revision.

## Production schema gate

The candidate's additive schema change creates the durable subscription review-hold table and indexes. It also adds the `usage_reward` workflow flag consumed by the existing account-deletion attribution migration; old workflows default to ineligible. Neither change is applied by the release workflow.

Before production release, compare the exact candidate migration hash with the production receiver's accepted migration journal. If the receiver rejects it, stop and use the repository's separately reviewed receiver-update route; do not bypass the receiver or run an ad-hoc SQL command. Take a fresh production database backup through the approved operator procedure and verify that it can be read before applying the reviewed migration through the supported database route. Afterward, verify the hold table and indexes, the `usage_reward` column and default, and that the deployed receiver recognizes the exact candidate migration hash before switching API/web images.

If the application release needs rollback, restore the prior API/web images through the release pipeline and keep this additive schema in place. Do not drop the hold table or discard hold rows as part of image rollback. Production remains a launch blocker until the deployed revision, migration journal, billing flags, webhook lane, and authenticated catalog are read back together.
