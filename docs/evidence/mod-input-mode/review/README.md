# November 23 review fixes

Functional review source: `c085ea956f1d0b3a1696021615407500d13e2d24`.
Latest application source: `671f56524f882c768509becb6dbdf436af41e032`.
The only diff between those application revisions adds two translation entries for the newly reachable Shots heading (EN `Shots`, JA `ショット`). Functional acceptance carries forward; fresh translation pixels are tracked separately. Later evidence commits change documentation only.

## Review verdicts

All three comments were accepted, reproduced, fixed and independently retested. None was rejected.

1. **P1 Kling 3.0 first-shot authoring**: empty structured inputs no longer penalize a mode. Single/Multi is reachable before the first shot; saved Multi remains selected. Adding a first shot sends `multi_shots: true` and one `multi_prompt` item. Empty Single sends false. [Choice screenshot](kling-choice.png).
2. **P2 unknown saved mode recovery**: runtime still rejects the unknown value until explicit repair. Both control renderers offer supported choices with a JA/EN unavailable-mode placeholder. The active compact editor flow was clicked, saved and reloaded. [Repair screenshot](unknown-repair.png). The unused full renderer was code-inspected, not mounted in the browser.
3. **P2 Omni disabled inline shots**: switching Customize Multi Shots off retains saved inline shots but omits them from mode selection and outgoing `multi_prompt`. Re-enable restores them. Connected inactive inputs still conflict instead of being silently ignored.

## Independent acceptance

- Fresh tester PASS: 47/47 browser checks, 55 API assertions, 995 registry scenarios across 39 contracts; zero browser page errors. See [browser results](browser-results.json) and [API results](api-results.json).
- Designer PASS on the functional fixes in JA/EN desktop, phone, iPad and 200%-equivalent viewports. Designer's translation finding was fixed in 671f565 and separately diff-reviewed.
- [101.44-second functional verification on c085ea9](functional-c085ea9.webm). Original recording, not relabeled as newer pixels. Includes loading transitions.
- Regression checks retain Economy Edit inference, Veo conflict, Wan meaningful choice and Seedance equivalent-choice hiding.

## Checks and boundaries

API/web typechecks and production builds, all 11 API scripts, MCP protocol/auth suite, 127 release safety tests and tracked secret scan passed. The web build retains its existing chunk-size warning.

Browser checks use the actual editor with isolated auth/catalog/workflow fixtures, no real database/provider or paid generation. Full `CapabilityControls` is not mounted in the current app, so only code inspection covers that renderer. The active compact renderer was browser-tested. Hosted GitHub CI remains unreadable (403), not green. Reo merges; deployment verification remains open. Existing untranslated `透かし` in Veo advanced controls is outside this PR, as is extra retained-inline-state copy. No new issue was created.

Earlier evidence in the parent directory is historical and does not substitute for these review-fix checks.
