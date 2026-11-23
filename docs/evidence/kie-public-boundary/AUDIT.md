# Provider identity boundary audit

## Confirmed causes

1. **Public privacy page**, Japanese and English, section 4. `apps/web/src/legal-content.ts` explicitly named the generation processor. This entered with legal-copy commit `f631bb1` on November 16, 2026. The same text ships in the public JavaScript bundle, so visitors did not need an account or to open the privacy page to find it.
2. **Anonymous catalog**, `GET /api/studio/catalog`, also used by MCP `get_catalog`. Full internal capability objects and parameter documentation were serialized, including provider documentation URLs, qualification sources and transport identifiers. Live verification found these in the enabled Seedream and DeepSeek entries. The complete local registry has the same issue across other offerings. MCP node inspection returned those same internal model objects.
3. **Generation quote responses**, HTTP and MCP. They returned internal pricing evidence URLs and notes plus the provider-named `kieCredits` field. Free registration and local composition estimates had the same evidence-source path. Billing catalog also exposed the provider-named conversion ratio field.
4. **Authorized run responses**, HTTP and MCP. The run DTO exposed `kieCreditsProvenance`. LLM output projection spread stored `kieCreditRateSource` and `kieCreditsProvenance` into the response. Production has seven stored LLM outputs with that rate-source field. Registered-result previews additionally returned the internal provider name in lineage.

These are product-code disclosure paths, not evidence of an unauthorized account intrusion. This audit does not identify who saw or copied the information.

## Fix

- Replace the processor's name in the privacy page with a generic but truthful AI-processing disclosure, keeping the data-sent explanation and layout.
- Project model metadata at its outbound boundary. Keep settings, modes, ports, outputs and admission schemas. Do not send request bindings, transport configuration, qualification evidence, source URLs or internal source-identity requirements. Public lineage uses a provider-neutral label; server validation still uses the original, unmodified objects.
- Project quotes and estimates without named internal fields or pricing-source evidence. No pricing calculation or billing mutation changes.
- Remove stored rate-source evidence from public LLM output and use a neutral name for credit provenance.
- Keep detailed errors unchanged, as requested. No internal comments or server-only logs are scrubbed.

## Other surfaces checked

- Repository is private according to GitHub's live repository metadata. Internal docs and history mention the processor but are not public Git content. Do not make this repository public without a separate disclosure review.
- Live marketplace response was empty. Production contained two active private workflows, neither with a provider name or provider domain in its graph. No workflow data was edited.
- All 40 production assets had no provider-name match in object keys, filenames or media metadata. Keys use `studio` or `studio-uploads` prefixes. Media DTOs use stored R2 copies and first-party media routes, not provider result URLs. Private raw receipts retain upstream URLs for recovery, but their public projection removes those receipts. No storage object or data was changed.
- Production had 38 runs and three stored errors. None of those error messages named the processor. They held the old generic acceptance error. Detailed error behavior from PR #67/#70 stays intact.
- Ledger metadata has internal provider billing keys, but billing history selects an allowlist that excludes metadata. No ledger rows were changed.
- Retired chat debug code still contains provider details but is not registered by the current Studio server. Admin secret labels are admin-only and remain unchanged.
- Landing HTML and metadata did not name the processor. `/sitemap.xml` and `/robots.txt` currently return the SPA HTML fallback rather than actual sitemap/robots documents; those responses had no processor name. Public asset names and text files had no matching provider identity.
- The new production frontend build has no provider domain, provider transport identifier, named credit field or rate-source marker. Incidental minified variable names resembling the three-letter name are not provider disclosures. No source maps were emitted.

## Validation

- New `apps/api/scripts/check-public-provider-view.ts`: all 142 model projections, no provider identity, unchanged server objects, settings, modes and outputs; retained user text and detailed errors; quote/evidence projection.
- All seven `apps/api/scripts/check-*.ts` scripts pass with a nonfunctional local DB URL. No paid calls.
- API and web TypeScript checks pass.
- Production frontend Vite build passes. Existing large-chunk warning only.
- MCP protocol compatibility suite passes all supported protocol revisions and auth rejection cases with unreachable fixture DB.
- Rendered English and Japanese privacy pages inspected. Screenshots in this directory show section 4, with no clipping or layout change.

## Limits

This is a code fix awaiting owner merge and deployment, not a claim that production is already scrubbed. Old cached/downloaded bundles cannot be recalled. No paid model generation was attempted. This was not a third-party security or legal audit.

## Extended audit, November 23, 2026

### MCP

All 72 registered tools were traced to their response producers, not only catalog/inspection/quote. See [MCP response-path inventory](MCP.md). Shared run DTOs cover run creation, polling and workflow history; node history separately uses the capability-output projection. Media and video-render responses use owned-storage URLs; inline images are made from those assets. Transcription returns job/result fields rather than internal runtime identity. Font/license notices, sound catalog/favorites, account, billing, moderation and refund paths had no additional automatic Kie disclosure identified.

The protocol suite now asserts provider-neutral discovery schemas, 401 rejection for calls to every tool without OAuth, and schema rejection for every tool's non-object arguments through the synthetic verified-subject transport. No successful production OAuth business calls, paid generation, mutations, payments or refunds were exercised. Detailed application errors remain unchanged by explicit owner choice. Those errors may identify an upstream provider, including through MCP. User-supplied text and generated content are not censored.

### Other accounts and public surfaces

- **Stripe:** live catalog showed 13 active/archived products with AdSurf names, no Kie in those names. Public business name is Adsurf and statement descriptor is ADSURF. Inspected the 1,800-credit product, Starter, Pro and Max product details and the Max annual price metadata, without finding Kie. These are bounded samples of descriptions and metadata, not an all-object Stripe export or a historical receipt/invoice audit. No settings changed.
- **Google OAuth:** live branding in project `adsurf` uses Adsurf, support address `adsurf.support@gmail.com`, home `https://adsurf.store`, privacy `/privacy` and terms `/terms`. No Kie in those branding fields. The linked privacy page was the known disclosure, fixed in this PR. No branding settings changed.
- **Outbound app mail:** source templates for password reset and Japanese/English OTP mail name AdSurf, not Kie. Live support sent-mail search and sender-focused searches in both connected mailboxes found no Kie match. This is not proof about every historical delivered email or every manually sent message.
- **GitHub:** both AdSurf repositories were confirmed private through live repository metadata. A public code-search hit in a separate repository was only cookie code and package integrity text, not Kie integration or AdSurf. A search for the provider domain outside the private AdSurf/basetable repositories returned no matches. Search indexes can be incomplete and cannot prove no deleted historical public content.
- **npm:** the matching `@adsurf/storefront-sdk` result belongs to a different owner/project. It is not evidence of this app's backend. No associated public package leak established.
- **Search, listings and advertisements:** public web queries for the app domain and the app/provider pairing did not establish another relevant leak. Same-name businesses and unrelated product listings were excluded. No authenticated advertising-account creative/history export was reviewed, so this is not a complete historical ad audit.
- **Archives/caches:** Wayback availability checks for the root and privacy URL returned no snapshot. A wildcard CDX query timed out. This does not establish that no archive, search cache, downloaded bundle or third-party copy exists. Already-distributed content cannot be recalled by this PR.
- **Google Analytics:** confirmed the AdSurf property under the support account, not the unrelated property in the other account. The visible last-28-days pages report uses sanitized app paths. Source analytics events send page title/path and normal signup/checkout fields, with no generation-provider field found. Historical event payloads, exports and access grants were not fully enumerated.
- **Clarity:** confirmed AdSurf project and Balanced masking. Recordings exist. Old public privacy-page text may remain in recorded DOM; this audit did not establish whether it was captured, shared or exported. No recordings, shares, masking settings or retention settings were changed.

### Remaining dashboard/history checks, not completed actions

If the goal includes retrospective erasure rather than stopping current app disclosures, separately review all Stripe product/price metadata and historical receipts, Clarity recordings/shared links/exports and account audiences, Analytics historical payloads/exports/access, advertising-account creatives/history, and archive/search removal options. These checks have not been performed exhaustively and no deletion or removal requests were submitted. Do not describe this audit as proof that nobody can discover the provider or that every past copy is gone.

### Observed external sources

- https://adsurf.store/
- https://adsurf.store/privacy
- https://adsurf.store/api/studio/catalog
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/settings/business-details
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/products/prod_VdHM2CRiimN94r
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/products/prod_Vd5dPgXTLZ5jhc
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/products/prod_Vd5dWkmeIVR6Yw
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/products/prod_Vd5dHlMnzA5mPF
- https://dashboard.stripe.com/acct_1UQGKdL93bIxU0yp/prices/price_1UbpSQL93bIxU0ypdBA1V2Y0
- https://console.cloud.google.com/auth/branding?project=adsurf
- https://analytics.google.com/analytics/web/?authuser=1#/a412368060p559415629/reports/explorer?params=_u..nav%3Dmaui&ruid=all-pages-and-screens,business-objectives,examine-user-behavior&collectionId=business-objectives&r=all-pages-and-screens
- https://clarity.microsoft.com/projects/view/z3mdpwsc18/settings?date=Last%203%20days
- https://github.com/reotam5/adsurf
- https://www.npmjs.com/package/@adsurf/storefront-sdk
