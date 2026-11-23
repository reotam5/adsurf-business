> Superseded for current acceptance by [November 23 review-fix verification](review/README.md). The source and media below describe the earlier candidate only.

# MOD verification

Application source reviewed: `3853fe92298e793112cbf397330c6f237958772a`.
The later evidence commit changes this directory only.

## Outcome

Independent tester: PASS. 17 focused assertions, 995 registry scenarios across 39 contracts, and 18 real-editor fixture checks. Independent designer: PASS in English and Japanese on desktop, phone, iPad and 200%-equivalent zoom. No browser page errors were reported.

| Acceptance | Evidence |
| --- | --- |
| Saved Text mode plus reference image infers Edit, including reload | [Economy screenshot](economy-connected.png), [verification recording](verification.webm), tester logs |
| Disconnect infers Text; undo and copied nodes infer Edit without rewriting stored mode | Real-editor tester checks in [source/log archive](test-source-logs.tgz) and recording |
| Inline and pending upstream inputs determine mode | Tester browser and binding checks |
| No meaningless Mode field for input-decided or equivalent routes | Economy screenshot; [Seedance detail](seedance-equivalent.png) |
| Genuine multiple accepting routes retain Mode | [Wan choice](real-choice-en.png); tester verifies saved choice |
| Genuine conflicting input families do not silently drop inputs | [Japanese Veo conflict](conflict-ja.png); evaluator/request rejection tests |
| Japanese/English and responsive review | [iPad](ipad-ja.png), [phone](phone-ja.png), [full design captures/results](design-captures.tgz) |

## Developer checks

- API and web TypeScript checks: pass.
- All 11 API check scripts: pass, run from apps/api with a disposable unreachable DATABASE_URL.
- New input-mode regression covers owned binding, inline references, outgoing request image URL, disconnect, retained stored data, conflicts, frame count inference, equivalent routes and 71 mode idempotence cases.
- API and web production builds: pass. Web emits the existing large-chunk warning.
- MCP protocol/auth compatibility suite: pass, including all 72 tools rejecting unauthenticated and non-object calls.
- Release safety suite: 127 tests pass.
- Tracked secret scan: clear.

## Boundaries

The browser checks use the real React editor with isolated auth/catalog/workflow fixtures, not production accounts or a real database/provider. No paid generation was performed. MCP compatibility checks use a synthetic verified subject, not a real authenticated MCP client. Model switching was checked through the browser preview function, not a model-picker click. The recording is the tester's original 36.2-second fixture verification and includes loading transitions. Full test details are in the archive.

GitHub hosted checks cannot be read with the current app permission (403). They are unverified, not green. Reo reviews and merges; production deployment and post-merge verification remain outstanding.

Non-blocking design notes: some existing advanced labels are untranslated, Wan mode names remain English in Japanese, and conflict copy could name specific inputs in a later change. No unrelated redesign is included.

No new issue was created, as instructed for this follow-up.
