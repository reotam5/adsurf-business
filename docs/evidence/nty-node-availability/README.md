# Current review follow-up

Application source `39cf419` supersedes `4bad2a8`. Independent targeted tester PASS on all three review fixes. Earlier UI evidence below remains valid for unchanged screens; review/verification.webm and review screenshots show the changed undo behavior on 39cf419.

- P1 transaction pool: admin settings reads use the existing transaction connection, not the global pool. Targeted adapter check passed; not a real Postgres saturation test.
- P2 HTTP creation: registered HTTP POST /workflows now uses the same createWorkflow function as MCP. Actual route test returned 403 for disabled Text and 200 for enabled Image.
- P2 disabled undo: Undo/Redo skip reintroducing unavailable kinds while preserving unrelated edits and removing dangling edges. Browser checks covered delete/autosave/undo, subsequent edits/autosaves and mixed-kind history. No user message is added.

Independent recheck uses local DB/auth fixtures, no real MCP client session and no paid run. API/web typechecks, all 10 API checks, MCP protocol/auth suite, 127 release safety tests and secret scan pass. Hosted CI remains unreadable and unverified.

# NTY validation

Original application source reviewed: `4bad2a8`. See current follow-up above for changed behavior and current evidence.

## Behavior

- Model-backed node types appear in creation menus only while at least one selectable model of that kind is enabled. This includes Composite, controlled by its existing `local/ffmpeg-compose` model row.
- More now contains default-enabled creation controls for Text, Upload, Video edit and Compare. Controls write to the existing admin settings table. No schema migration is needed.
- Toolbar, Add Node, connected-add choices, keyboard paste, Paste menus, OS file drops and file reuse use the catalog creation policy.
- Shared workflow create/save functions reject newly added or retyped unavailable kinds, including MCP callers. Existing saved nodes remain editable and render normally. Existing model-disabled execution rules remain in effect.
- Disabling a utility hides creation only. It does not delete nodes or disable existing utility behavior.

## Independent review

Independent tester: PASS on `4bad2a8`. Coverage included server create/save admission, editing saved disabled Text, ownership rejection, utility controls, model-backed visibility, Paste and file reuse paths. Early findings about stale Paste and file-reuse affordances were fixed and rechecked.

Independent designer: PASS on `4bad2a8`. Desktop, phone cold-load, iPad and zoom review passed. Earlier phone clipping after resizing was not present on a cold load. Utility controls reuse the existing row/segmented-control pattern and order, without provider configuration badges.

## Developer checks

- API and web TypeScript checks pass.
- All 10 API check scripts pass.
- MCP protocol compatibility/auth tests pass across supported protocol revisions; all 72 tools reject unauthenticated and non-object calls in the test transport.
- 127 release safety tests pass.
- Tracked secret scan passes.

## Scope and limits

All validation used isolated local fixtures. Database persistence was emulated, not verified against a real Postgres database. No real authenticated MCP client session or paid provider generation was used. No production settings, workflows, payments or deployments were changed. The bot token cannot read hosted CI results, so CI status is unverified and must not be described as green.

No new issue was created for this request, following the current project-owner instruction. Reo reviews and merges the bot PR; production stays unchanged until that merge and deployment.

## Evidence

- `admin-desktop.png`, `tester-admin.png`: independent admin row checks.
- `admin-phone.png`: cold-load phone layout.
- `menu-text-disabled.png`: disabled Text and model kinds absent from creation menu.
- `files-upload-disabled.png`: existing Text remains, files stay viewable without reuse warnings.

- `creation-verification.webm`: 26-second implementation verification recording from application source `4bad2a8`, showing admin utility rows, disabled Text and the resulting canvas menu. Responsive acceptance is supported by the independent screenshots, not this resize recording.
- `tester-ui.log`: independent browser verification output.
- `independent-nty-check.ts`, `independent-workflows.ts`: isolated verification fixtures, not product runtime.
