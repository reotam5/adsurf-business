# Studio dependency decisions, 2026-10-29

## Remotion 4.0.539

Pinned core/Player, renderer and bundler. Source-available, not MIT. Exact package LICENSE.md read before adoption. Free license allows individuals and for-profit organizations with up to three employees to make commercial videos; prohibits selling a derivative of Remotion itself. Current owner explicitly answered that he alone develops/operates AdSurf, after a question covering employees, contractors and other organizations. Re-check eligibility if this changes. We own template-driven composition and UI; customers submit only validated content and media, never arbitrary React/Remotion code.

Sources actually read:
- https://www.remotion.dev/docs/license/faq (SaaS/automation permitted for free-license users; arbitrary uploaded Remotion projects not permitted)
- https://www.remotion.pro/terms-4-0 (current v4 terms, linked by v5 page)
- https://www.remotion.dev/docs/terms (UPCOMING v5 terms only, not confused with shipped v4)
- Installed tarball remotion@4.0.539, package/LICENSE.md
- https://www.remotion.dev/docs/player/integration
- https://www.remotion.dev/docs/renderer/render-media

No paid starter, account, cloud render subscription or commercial license purchased. Self-hosted preview/render on existing infrastructure. Preserve license notices. Codec patent rights remain distinct from this library license. Current usage is local engineering and fixtures, not a production release.

## Security audit

Initial Remotion bundler dependency tree pinned zod 4.5.4, flagged high for oversized collection validation. Root override to zod 4.6.7 applied and build/Player/render tests repeated successfully. npm audit after override: zero high/critical, four moderate findings in inherited drizzle-kit/esbuild toolchain. No blind force-fix/downgrade applied. Editor code split so Remotion is loaded only when entering an edit.

## Other editor candidates

No Twick/OpenVideo/paid starter code adopted. Licenses and integration would require separate review. Existing native FFmpeg is retained for media processing; do not represent its components/codecs as uniformly permissive.
