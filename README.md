# Slim launch-readiness verification

Application candidate: `2b1326717a8b786f230720052f8d2f419e08607f` on `bot/slim-launch-readiness`.
Base: `5b1dd87234af70e1b93603a6ea4ea9a019aab8a3`.

This evidence branch is separate from the application change. None of these files ships in the app.

## Recordings

These MP4 files are downloadable from their GitHub file pages using **View raw**. GitHub does not show an inline player on these file pages.

| Language | Desktop, 1440 x 900 | Phone, 390 x 900 |
| --- | --- | --- |
| Japanese | [Watch/download](flow-ja-desktop.mp4) | [Watch/download](flow-ja-phone.mp4) |
| English | [Watch/download](flow-en-desktop.mp4) | [Watch/download](flow-en-phone.mp4) |

Each recording shows published pricing loading and recovery, separate tokusho plan and pack prices, the simple refund sentence, and checkout loading, iframe ready, error, retry, and Escape. Viewing pauses and a fixed verification caption make the states readable. The caption is recording-only, not application UI.

## Screenshots and results

| Detail | Japanese | English |
| --- | --- | --- |
| Pricing | [Desktop](pricing-ja-desktop.png), [phone](pricing-ja-phone.png) | [Desktop](pricing-en-desktop.png), [phone](pricing-en-phone.png) |
| Tokusho | [Desktop](tokusho-ja-desktop.png), [phone](tokusho-ja-phone.png) | [Desktop](tokusho-en-desktop.png), [phone](tokusho-en-phone.png) |
| Checkout loading | [Desktop](checkout-loading-ja-desktop.png), [phone](checkout-loading-ja-phone.png) | [Desktop](checkout-loading-en-desktop.png), [phone](checkout-loading-en-phone.png) |
| Disabled purchase | [375px](disabled-pricing-ja-375.png) | [375px](disabled-pricing-en-375.png) |

- `pricing-<ja|en>-<desktop|phone>.png`: changed landing pricing section.
- `landing-<ja|en>-<desktop|phone>.png`: full landing page.
- `tokusho-<ja|en>-<desktop|phone>.png`: legal notice with endpoint-driven prices.
- `terms-<ja|en>-<desktop|phone>.png`: simple refund wording in context.
- `checkout-loading-<ja|en>-<desktop|phone>.png`: checkout indicator while the fixture is deliberately not ready.
- `loading-*`, `error-*`, `malformed-*`, `unpublished-*`: honest fallback states with no hardcoded plan prices.
- `disabled-pricing-*`, `disabled-loading-pricing-*`: purchase-disabled plans with non-round prices at 1440px and 375px. Their plan-slot heights match exactly before and after loading.
- `ui-results.json`, `ui-results.txt`: all 48 passing UI groups. Geometry covers JA/EN, available and purchase-disabled non-round offers, and widths 1440, 1280, 1100, 1060, 761, 760, 390, 375, and 320px. Loading-to-loaded heights match within 1px on both pages. Retry tests check that the public endpoint is fetched again.
- `api-results.txt`: actual unauthenticated public endpoint tests, including unpublished, invalid, and purchase-disabled cases.
- `provenance.json`: exact application source hashes, candidate, base, and video hashes.
- `record-human-verification.mjs`, `slc-disabled-capture.mjs`: recording and extra screenshot helpers. Run from the project with Playwright installed and the built frontend serving on loopback.

Independent functional review: PASS. Independent UI review: APPROVE. Both verdicts name the exact application candidate above. The independent recheck found 0px shift with purchase-disabled offers.

## Environment and limits

Screenshots and recordings use the production frontend build on an isolated loopback server, with local API, auth, and Stripe UI fixtures. The endpoint was also tested with real unauthenticated Fastify requests against an empty disposable PostgreSQL database.

Plan fixture prices are intentionally unusual: US$27, US$51, and US$103 monthly, plus a separate non-round fixture. These are test data, not live price claims. No production data was read or changed. No real sign-in, payment, email, or AI request was made.
