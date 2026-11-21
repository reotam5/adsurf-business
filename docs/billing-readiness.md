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

To run the full Checkout journey, set `ADSURF_BILLING_QA_INTERACTIVE=1`. The runner prints a local embedded Checkout URL and waits for the operator to finish each TEST-only purchase. The fake-provider suite also runs before the Stripe cases.

Stripe TEST creates provider test objects. The suite cancels the test subscriptions it creates, uses no live keys, and does not move real funds. Its deterministic proration fixture can publish a temporary TEST-only price. Preserve each run's output with the candidate commit and issue evidence; do not treat a TEST result as proof of a deployed production revision.
