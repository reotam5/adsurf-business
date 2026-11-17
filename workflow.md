# AdSurf development workflow

This is the development rulebook for `reotam5/adsurf-business`.
The issue is the specification and decision record; the project is the live work queue; the PR is the reviewable change and evidence package.

Every issue has one dedicated owner, accountable from planning through verified production outcome. The owner directs PRD writing, specification, development, QA, and design work, carries the full context between specialists, resolves feedback, and keeps the issue current. Coordination arranges the needed specialists and parallel assignments; the owner remains accountable rather than dropping the ticket at a handoff. Tester and designer verdicts stay independent of implementation. The project owner (Instinct) decides product, business, and technical direction within Reo's standing limits; Reo is asked only for what exclusively needs him.

Project: https://github.com/users/reotam5/projects/9

## 1. Board contract

| Lane | Meaning | Exit condition |
| --- | --- | --- |
| Todo | An issue has been accepted into the queue, not yet planned. | Claim it and move it to Planning before starting the plan. |
| Planning | Write the complete PRD, technical specification, and verification plan in the issue. | Open direction questions are decided and recorded; acceptance criteria and implementation details are actionable. |
| In Progress | Implementation is actively owned in an isolated git worktree. Multiple independent issues run in parallel. | Implementation and developer checks are complete for an exact commit. |
| In Review | Independent tester verification and designer UI/UX review. This is not Reo's PR approval queue. | Both reviewers pass the exact candidate, required videos are attached, and findings are fixed and rechecked. |
| PR Review | Ready for Reo to watch the evidence, review the change, and merge the PR. | Reo reviews and merges. Deployment is then verified, not merely assumed. |
| Need Human | Something only Reo can provide or authorize blocks safe progress: spending or budget, sign-in or verification, an asset or input only he can supply, or a legal/identity fact only he can confirm. Direction questions never land here; the project owner decides them. | The answer is recorded and the issue returns to its prior stage for all remaining checks. |
| Done | The accepted change is merged and its applicable release outcome is verified. | No open acceptance, review, or release blocker remains. |

Direction belongs to the project owner. When an issue owner hits an unresolved product, business, or technical choice, they bring it to the project owner with the grounded options and a recommendation; the project owner decides, and the decision and rationale are recorded in the issue. Owners do not park tickets on Reo for direction, and they do not guess: an unanswered direction question stays with the project owner until it is decided.

Need Human is reserved for what only Reo can provide or authorize: spending or budget approval, sign-in, verification codes or account access, an asset or decision that is personally his (such as his own finished workflow), and legal or identity facts only he can confirm. His PR review and merge are separate and always his. Need Human is an interrupt, not a shortcut. Record the previous lane, the exact question, options, recommendation, impact, and what can continue. Keep independent work moving. Never infer an answer, skip verification, or move a blocked ticket to PR Review to make the queue look clear.

## 2. Stage exit gates

Before a card moves lanes, its owner verifies the gate for that transition against real evidence. A gate item is checked only when the evidence exists and is recorded on the issue or PR; reported completion never replaces verification.

Todo to Planning:
- [ ] The issue exists with a clear title, user need or reproduction, and expected outcome.
- [ ] The issue is on AdSurf Tasks with Status set, and a dedicated owner is assigned and recorded.

Planning to In Progress:
- [ ] The plan is complete in the issue: scope, acceptance criteria, test coverage, reviewer and designer mapping, and the evidence each criterion will produce.
- [ ] Every direction question is decided by the project owner and the decision is recorded; no open question remains.
- [ ] The developer has been briefed with everything needed: decisions, relevant source pointers, and the exact acceptance checks.

In Progress to In Review:
- [ ] The candidate is frozen at an exact commit SHA, with branch, base, and worktree or runtime recorded.
- [ ] Developer checks actually ran on that SHA; the commands and results are recorded, not summarized from memory.
- [ ] The reviewed source matches the runtime under review (verified by file or hash readback), and no shared-runtime conflict is open.
- [ ] The PR body draft maps every acceptance criterion to its evidence: test, artifact, or video.

In Review to PR Review (opening the PR):
- [ ] Independent tester and designer passed this exact SHA, and their verdicts name the commit they verified.
- [ ] The PR is authored by the AdSurf bot account, never by Reo's own account, so his review and merge route stays open. Before handoff, verify on the live PR that the author is not the only available approver and that the required Code Owner approval can come from Reo.
- [ ] Videos are attached, and their playback and access were verified.
- [ ] Hosted checks are green on the exact head SHA named in the body; a green run on an older commit does not count.
- [ ] The PR is opened ready, not as a draft, references its issue with Refs #, and the issue is actually linked in the PR's Development section, verified on the live PR before handoff. Reference the issue with Refs #, never closing keywords (Closes, Fixes, Resolves). Note that this repository auto-closes Development-linked issues on merge, so linkage alone does not keep an issue open.

PR Review to Done:
- [ ] Reo reviewed and merged; the assistant does not merge.
- [ ] The release or deploy run on the merged commit completed, and its result was observed, not assumed.
- [ ] The deployed revision was verified in production (health, login, smoke path) before the card moves to Done.
- [ ] After any merge, reconcile the board at once: the issue leaves PR Review for its truthful lane. A merged PR with unfinished acceptance, such as an unverified or failed production release, returns to In Progress, never to Done; if the merge auto-closed the issue before its acceptance completed, reopen it and keep it open until production verification finishes. A documentation-only change whose acceptance completes at merge may let its issue close.

Any lane to Need Human:
- [ ] The need is owner-exclusive under the board contract; the previous lane, exact question, options, and recommendation are recorded.
- [ ] On resolution, the decision is recorded in the issue and the card returns to its recorded lane.

## 3. Intake and continuous pickup

- [ ] Every new task, feature, and bug gets a repository issue with a clear title, user need or reproduction, expected outcome, and relevant context.
- [ ] Attach the issue to AdSurf Tasks and set Status to Todo. Creating an issue without confirming its project membership and status is incomplete intake.
- [ ] Use issues, not standalone project draft cards, as the work record. Link related issues and dependencies; do not silently duplicate or import another backlog.
- [ ] The queue coordinator keeps watching Todo and assigns a dedicated owner to every issue without asking Reo to repeat the instruction. All issues move forward in parallel, including planning and review, not only those already in In Progress. Check the live board before acting, including whether somebody else has already claimed or completed the work.
- [ ] Move every claimed issue to Planning first. Record ownership and the next action so a restart does not produce duplicate work.
- [ ] Respect explicit priorities and real dependencies without creating a serial queue. Start all independent work in parallel; record and revisit any dependency that truly blocks a step. Internal dependencies stay with the issue owner and coordinator; do not send Reo implementation chores. One blocked issue never holds unrelated issues.
- [ ] Reconcile Planning, In Progress, In Review, PR Review, and Need Human on each queue check. A lane is a truthful state, not a promise that somebody may start later.
- [ ] Existing In Progress issues remain active concurrently. Parallelize independent implementation and reviews; serialize shared runtime changes, resource-heavy jobs, and integration steps that could conflict.
- [ ] If monitoring or execution stops, report the gap and recovery plan. A document or a configured automation is not proof that pickup is running.

## 4. Planning: everything the developer needs

Put the PRD and specification in the issue body, with dated decision updates in comments. The developer should not need to rediscover product intent. Planning must cover the following, proportionate to the ticket but with no hidden decisions:

### PRD

- [ ] Problem, intended users, business purpose, and current behavior.
- [ ] Desired behavior, user journeys, business rules, calculations, permissions, limits, state transitions, and failure/recovery behavior.
- [ ] Goals, non-goals, boundaries, dependencies, and measurable success.
- [ ] Acceptance criteria stated as observable pass/fail outcomes, including negative cases and regressions.
- [ ] Open questions and decisions, with source and rationale. Direction questions are decided by the project owner during planning and recorded here. Do not turn guesses into requirements or park direction on Reo.

### Technical specification

- [ ] Relevant existing architecture and exact integration points, files/modules, API contracts, types, and data flow.
- [ ] Data model/schema changes, migration and rollback plan when applicable, concurrency, idempotency, retries, and backward compatibility.
- [ ] Authentication/authorization, security, privacy, validation boundaries, error reporting, and operational visibility.
- [ ] Implementation steps, dependencies between steps, worktree/branch ownership, shared-file risks, and integration order.
- [ ] Configuration and deployment implications, runtime/resource needs, and a safe rollback or recovery path.
- [ ] Risks and alternatives considered. No unrelated refactor hidden inside the ticket.

### UI/UX acceptance criteria

- [ ] Screens, flows, layout, component behavior, copy, and existing design conventions.
- [ ] Loading, empty, success, error, disabled, retry, and interrupted states.
- [ ] Desktop and mobile behavior, keyboard/accessibility expectations, contrast/readability, and discoverability.
- [ ] Relevant mockups or visual references and clear conditions for designer approval.
- [ ] For a non-visual change, state why UI/UX is not affected and have the designer confirm that scope rather than fabricate a UI pass.

### Verification plan

- [ ] Map every acceptance criterion to a test, reviewer, environment, expected result, and evidence.
- [ ] Include unit/integration checks, complete user flows, edge cases, failure paths, and relevant regression coverage.
- [ ] Define isolated fixtures/accounts and cleanup; prevent real AI spend, live charges, emails, destructive operations, or production writes during tests unless separately authorized.
- [ ] Identify the exact screens and flows to record on video, plus logs/screenshots needed for non-visual behavior.
- [ ] Define post-merge production checks, deployment scope, monitoring, and failure/rollback handling.

Only move to In Progress when the plan is implementable and no open question remains. A new direction question during implementation or review goes to the project owner; only something exclusively Reo's uses Need Human, and it records the stage to return to.

## 5. Implementation and parallel worktrees

- [ ] Start each issue from the current reviewed main baseline on its own `bot/<issue>-<short-name>` branch and git worktree. Record the base SHA, branch, worktree, and owner in the issue.
- [ ] Inspect existing worktrees and dirty changes first. Never reset, stash, overwrite, clean, or delete somebody else's work to make room.
- [ ] Use separate ports, services, data stores, queues, fixture names, and build outputs where work runs concurrently. A worktree alone does not isolate Docker, a database, or the shared preview.
- [ ] Assign one owner for shared runtime/configuration changes. Coordinate dependencies and shared files; integrate deliberately and rerun affected tests.
- [ ] Keep implementation scoped to the plan. Update the issue when facts change; bring substantive unresolved product choices to the project owner for a recorded decision.
- [ ] Run developer checks before independent review. Record exact commands, results, known limitations, and candidate SHA.
- [ ] Do not use paid AI generation or live billing for verification. Use mocks/test mode and isolated data. Do not remove actual provider errors or substitute locally predicted provider restrictions for provider responses.
- [ ] Check capacity before builds or recordings. Never run a large build or broad prune against scarce shared disk. Remove only specifically approved disposable artifacts, preserving user work, rollback data, and active environments.
- [ ] Issue owners may prepare, open, and update bot-authored PRs without asking Reo for approval of each PR or its wording. Reo reviews the PR itself and merges it. No direct main pushes or assistant merges; this PR authority does not extend to spending or unrelated communications.

## 6. Independent review and verification

When developer checks pass, move to In Review. The implementer is not the final verifier of their own work. Do not open an early or draft PR as a CI or evidence workspace. Complete implementation, pre-PR checks, independent tester and designer review, and recordings before opening the PR. Prepare the evidence package locally and attach it when opening the ready candidate.

### Tester

- [ ] Independently execute the issue's verification plan against the exact candidate SHA.
- [ ] Exercise whole user flows, negative paths, and regressions. Challenge assumptions; passing a build or reading code is not a user-flow test.
- [ ] Record the environment, fixture identity without secrets, commands, expected/actual results, failures, and evidence.
- [ ] Treat untested, blocked, flaky, and failed checks distinctly. None counts as passed.

### Designer

- [ ] Independently inspect actual running UI pixels and interactions against the issue's UI/UX criteria.
- [ ] Review usability, hierarchy, layout, copy, responsiveness, accessibility, and all relevant states. Screenshots or code alone do not prove interactions work.
- [ ] Give specific blocking findings and verify the fixes, rather than asking Reo to do acceptance testing.
- [ ] Record a scoped non-UI assessment when the ticket truly has no UI effect.

Both are strict last-line reviewers. Review is not a rubber stamp. Fix findings, rerun affected verification, and obtain both passes on the latest candidate. A later code change invalidates affected earlier results; preserve evidence history and clearly mark the current version.

## 7. Video and PR evidence

Record verification and UI/UX review while performing them. A recreated demonstration is not a substitute for the test record.

- [ ] Tie each recording to the issue, candidate SHA, environment, reviewer role, and acceptance criteria demonstrated.
- [ ] Show enough context and the complete flow to establish the result. Keep videos readable and focused; include mobile coverage when applicable.
- [ ] Use test data and redact or avoid credentials, tokens, private customer data, personal addresses, billing details, and unrelated tabs/notifications.
- [ ] Attach the videos to the PR, alongside a short criterion-to-evidence index, test results, designer findings and disposition, and any limitations.
- [ ] Open the uploaded videos and verify playback and access for Reo. A local path, upload attempt, screenshot, or untested link does not meet the video requirement.
- [ ] For non-visual changes, include a recording of the relevant verification/results plus machine-readable or textual evidence; explain the non-UI scope honestly.
- [ ] If capture, upload, access, or playback fails, fix it before PR Review. If something only Reo can provide is genuinely needed, move to Need Human and name the gap. Never label missing evidence as complete.

The PR must link the issue, explain the change and non-goals, name the tested SHA and environments, show tester/designer verdicts, list verification commands/results and video links, and describe release/rollback implications. Choose the issue link to match what the PR actually completes:

- [ ] Use `Closes #<issue>` for a PR that fully completes the issue, with no remaining acceptance, review, or applicable release-verification blocker. Do not carry a non-closing `Refs` link from a sample PR into a complete PR.
- [ ] Use `Refs #<issue>` for partial work, samples, or an issue that must stay open for post-merge deployment verification. State what remains and who will verify it; close the issue only after that outcome is checked. Never use a closing link to close unfinished scope.
- [ ] Before handoff, check the actual PR body and Development link against the intended issue and base branch. Confirm that the chosen link will close the issue on the intended merge; a plain `Refs` reference is not a closing link, and closing keywords targeting a non-default branch must not be assumed to auto-close it.
- [ ] After merge, verify the actual issue and project status. If no work remains, confirm issue closure and the configured Done transition; otherwise keep the remaining work visible rather than moving it to Done.

Open a PR only after implementation, all pre-PR checks, both independent passes, and recorded evidence preparation are complete, with no open blocking question. Attach the prepared videos, verify upload/playback/access, and wait for PR-triggered hosted checks to pass on the exact candidate. Those checks necessarily run after creation; do not ask Reo to review or merge while they are pending. Only then move the issue to PR Review and notify Reo with the ready PR and evidence. Never use a draft PR to start unfinished review, testing, or evidence work. Do not merge it for him.

## 8. Reo review, merge, and production

- [ ] Reo watches the evidence, reviews the PR, requests changes or approves, and merges. His review is the human gate, not a substitute for tester or designer work.
- [ ] Requested changes return to the appropriate implementation/review stage. Update the candidate SHA and evidence before returning to PR Review.
- [ ] A Reo-reviewed merge into main triggers the configured automatic API/web deployment pipeline. Do not dispatch a separate release or bypass the merge gate.
- [ ] Watch the actual release run through completion. Confirm the deployed revision and safe production health/smoke checks, not merely a green PR check or merge notification.
- [ ] Keep the issue open and truthfully marked as awaiting deployment verification until that outcome is known. A failed release is not Done; record the failure, recovery, and anything that needs Reo.
- [ ] Only then move to Done and close the issue with PR, release-run, revision, verification results, and remaining follow-ups if any.

The current automatic pipeline covers API/web. Worker/media-helper changes, database migrations, and other release effects require an explicit reviewed plan and supported release route; never assume the API/web pipeline deploys them. Its first real production release and live rollback still need observation, so do not claim them proven from setup tests.

## 9. Operating checklist

For each queue check:

1. Read current project membership/status, open issues/PRs, owners, and recent decisions. Reconcile already-completed work before starting anything.
2. Assign a dedicated owner to every Todo issue and move each to Planning in parallel; owners direct PRD/spec/development/QA/design work, route direction questions to the project owner, and reserve Need Human for what only Reo can provide.
3. Keep independent In Progress issues moving in separate worktrees and environments. Coordinate shared resources.
4. Arrange independent tester and designer reviews and video capture; fix and recheck findings.
5. Admit only fully evidenced candidates to PR Review. Leave merge authority with Reo.
6. Follow reviewed merges to verified release outcomes, then close Done issues.
7. Report actionable blockers or changed expectations; keep quiet when the queue is unchanged. Never let an absent worker or expired watch silently look like active progress.
8. Capture each lesson that made work faster or safer into "Speed lessons and continuous learning" via the documentation PR route, so it becomes a standing rule rather than a one-off note.

## 10. Speed lessons and continuous learning

These lessons are standing rules, recorded from real sessions so future work follows them from the start. Add a new lesson here, through the normal documentation PR route, whenever a session surfaces a faster or safer way to work.

- [ ] Parallel by default. A shared development machine is not by itself a reason to serialize issues. Before queuing one issue behind another, name the actual conflict: a shared file or worktree, port, database, Docker service, or measured CPU, memory, or disk pressure. No real conflict means both issues run at once, each in its own worktree with its own ports and outputs. Record the real conflict and the reservation when one exists; never invent a serial queue.
- [ ] Isolate to unblock. When shared state genuinely blocks a step, prefer a clean isolated copy of the needed source over waiting for the shared resource. Verify the isolated copy matches the reviewed baseline before trusting results from it.
- [ ] Hand off complete context early. Every assignment to a specialist starts with the decisions, source pointers, access, and acceptance checks they need. Nobody should rediscover intent or ask again for what was already known.
- [ ] Reuse verified work. When part of a candidate is unchanged since its last independent review, confirm the unchanged parts match exactly and re-verify only the changed material. A later change invalidates only the checks it affects.
- [ ] Batch and fix at the source. Group safe reads and setup into one pass instead of many round trips. When a build prerequisite is missing, fix it once at the owning build route so every issue benefits, instead of per-issue workarounds.
- [ ] Truthful status, always. A card sits in In Progress whenever work is actually underway; active work never waits in Planning, and nothing reaches Done before merge and verified release. Stale lanes hide real progress and distort priorities.
- [ ] Preserve evidence. Keep original failed-run logs, artifacts, and user data. Verify fixes against preserved evidence; never repair, overwrite, or discard it.
- [ ] Ask Reo only what only he can answer. Every avoidable question is a queue delay; direction stays with the project owner.

This workflow does not authorize bulk import, tracker migration, spending, or unrelated feature scope. It preserves the already-approved automatic API/web deployment of PRs Reo reviews and merges into main; no additional blanket approval is required for that supported release path.
