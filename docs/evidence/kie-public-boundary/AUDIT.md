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
