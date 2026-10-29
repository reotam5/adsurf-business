# Guided studio implementation

## Scope and release controls

User authorization: 2026-10-29, full guided studio implementation. Technical choices delegated. Each AI-credit budget needs separate approval. No paid generation calls in foundation work. Production still requires staging review and explicit go-ahead.

Flow: link/description, story options and revision, optional characters (face, outfit, combined sheet), props/locations, resource approval, scene storyboard approval, per-scene generation, complete AI-edited first cut with editable text/music/transitions/timing, chat and manual editing of the same state.

Approval selects a version, never locks editing. Preserve old outputs and unaffected branches. Explicit dependency bindings make the impact visible and prevent silent paid regeneration. SNS examples are editing inspiration, not reusable media rights.

## Isolation and state

New `studio_projects` JSON document and monotonic revision, with `studio_events` idempotency log. Legacy notebook/chat/brief/shots remain unchanged. Commands are authenticated, project-owned, strict-schema validated, atomic under project row lock, and optimistic-concurrency checked. One request ID cannot mutate twice. Media references are scoped to project and owner. Additive schema only.

Studio nodes carry immutable numbered revisions, exact upstream version bindings and a selected approval version. Downstream versions remain stored when upstream changes; transitive review flags do not delete anything. Restore creates a fresh revision with historical dependency bindings. Cycle prevention and bounded content/history protect state. First cut is persistent composition data, not a flattened render; render is derivative.

## Progress

- Implemented domain graph, impact reporting, revision history/restore, approval gates and initial composition schema.
- Domain tests: transitive invalidation, unaffected branch preservation, restore, cycle rejection, missing-media approval gate, first-cut revision binding and editable overlays. 5 passed.
- Added isolated transactional command/read routes and additive schema. API TypeScript build passes.
- No staging deployment of studio yet. UI, assistant, providers, render/export and full interaction/regression validation remain underway.

## Acceptance

Actual customer journey on desktop and narrow mobile with screenshots. Verify draft survival on errors/reload/conflicts, no duplicate paid jobs, current-version approvals, per-scene regeneration without losing unrelated edits, readable/usable chat and editor, real media playback and export inspection. Mock/fixture tests never count as live-provider quality proof.

### Two-stage prompt pipeline

Re-read Mac prompts on 2026-10-29 after user's explicit requirement. Character, prop and location source files copied byte-exact with SHA-256 retained. Creative templates are data for the model, not instructions governing development. `prompt-pipeline.ts` separates multimodal prompt authorship from image execution, retaining template hash/version, author model, generated prompt and ordered image role/asset/version/hash bindings. Both stages resolve the same source images; changed versions/content are rejected before generation. No provider calls in these tests. Seven domain/pipeline tests now pass.

Source templates: character `ea4357b280767e3505698e9e3df1685721c5e50b8d9413b72022644bd63712e3`, location `2a89db3cff50979f67efd52ddfba69883c97ff2e507b7d32e6270a61812b49d1`, prop `9928d482da3bfd15deee6c1dc32783c65f343f4233d033131c1e0508ff844b85`. Character outfit logo exclusion is template-specific; prop preserves existing branding. Location dimension estimates remain estimates, not measured facts. Video library examples are not blanket character/religious/audio/logo requirements.
