# Slim launch-readiness verification

Application candidate: `602054df290c7db153c46c4be72987debb6b37a2` on `bot/slim-launch-readiness`.
Base: current main `5b1dd87`.

This evidence branch is separate from the application change. None of these screenshots or recordings ships in the app.

## What to inspect

- `landing-<ja|en>-<desktop|phone>.png`: full landing page.
- `pricing-<ja|en>-<desktop|phone>.png`: readable detail of the changed pricing section.
- `tokusho-<ja|en>-<desktop|phone>.png`: public legal notice, including prices from the same endpoint.
- `terms-<ja|en>-<desktop|phone>.png`: simple refund wording in context.
- `checkout-loading-<ja|en>-<desktop|phone>.png`: checkout indicator while the local Stripe fixture is deliberately not ready.
- `flow-<ja|en>-<desktop|phone>.mp4`: actual verification recording, including loading, iframe ready, Escape, failure, and retry. The recording helper adds short viewing pauses to the same assertions for readability.
- `unpublished-*`, `error-*`, `malformed-*`, `loading-*`: honest pricing fallback states. No hardcoded plan prices appear.
- `api-results.txt`, `ui-results.json`, `ui-results.txt`: executed developer-check results.
- `provenance.json`: exact source hashes, candidate, base, environment and fixture caveats.
- `record-human-verification.mjs`: the same UI assertions with viewing pauses, used for these videos; `recording-results.txt` is its output.

## Environment and limits

Desktop is 1440 x 900 CSS pixels; phone is 390 x 900. Japanese and English are covered. Screenshots came from the production frontend build served on an isolated loopback server. API, auth and Stripe responses in the UI tests are local fixtures. The public billing endpoint was also tested through actual unauthenticated Fastify requests and an empty disposable PostgreSQL database.

The intentionally unusual plan fixture prices ($27/$51/$103 monthly) make stale hardcoded prices visible. They are test data, not a claim about current live prices. No production data was read or changed, and no real sign-in, payment, email or AI request was made.

Developer visual inspection covered pricing, legal copy, loading, and fallback states in both languages and sizes. An initial Japanese loader wrap was fixed before this candidate. The pre-existing narrow-phone workflow-board layout is unchanged from main and outside this slice.

Independent reviewer verdicts belong in the PR body and refer to the exact application candidate, not this evidence-only branch.
