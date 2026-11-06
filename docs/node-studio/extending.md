# Extending Node Studio: nodes, models, providers

Design rules (owner-stated): one shared flow, as few special cases as possible;
no per-model branches; the framework's documented approach before custom design;
keep model-facing definitions lean. The capability contract exists so the UI and
execution engine stay generic — extend it, don't branch around it.

## Add a node kind

1. Subclass `NodeDefinition` in `apps/web/src/editor/node-definition.ts` (or add a
   `ModelNodeDefinition` entry when the kind is a plain AI model kind). Declare
   only what is genuinely kind-specific: `kind`, `label`, `icon`, `media`,
   palette membership, `accepts` creation hints, prompt placeholder.
2. Register the instance in `NODE_DEFINITIONS` and add the kind to
   `PALETTE_ORDER` if it belongs in the add-node palette.
3. Input ports, output type, parameters and execution come from the selected
   model's server-declared capabilities — never from branches keyed on a model
   id. Utility (non-executable) nodes set `executable = false` and declare their
   own output via `outputFor`.

## Add a model to an existing kind

Add a catalog entry, don't touch the canvas:

- Image models live in `apps/api/src/image-models.ts`; chat models in
  `apps/api/src/chat-models.ts`; everything else directly in
  `apps/api/src/node-studio/catalog.ts` (`STUDIO_MODELS`).
- Declare the model's capabilities in `apps/api/src/node-studio/capabilities.ts`:
  input roles with accepted wire types, cardinality, required flags and the
  machine-readable execution `mapping`, the single output, `exclusiveGroups`,
  and `unsupportedModes` for documented provider modes the adapter does not
  implement (those reject, they are never silently accepted or dropped).
- Ground every entry in the provider's official docs and cite the source +
  fetch date in a comment, like the existing entries do.
- Pricing: only verified provider rates. If the price is not verified, return no
  estimate — the quote route answers `estimate_unavailable` honestly.
- Keep per-model mapping to endpoint/model-ID/payload-shape level. If you find
  yourself writing `if (modelId === ...)` in shared code, stop and move the
  difference into capabilities/parameters.

## Add a provider

1. Implement `GenerationProvider` in `apps/api/src/node-studio/providers/`
   (see `provider.ts`): async task lifecycle (`createTask`, `pollTask`,
   `taskState`, `creditsConsumed`, `outputUrls`, `downloadOutput`), sync chat
   (`chatCompletion`), usage-rate billing (`llmCreditsForUsage`,
   `parseLlmUsage`, `llmRateSource`) and `isRejection`.
2. Register it in `providers/registry.ts` (`registerProvider`).
3. Point catalog models at its id via `StudioModel.provider`.

Invariants that keep billing honest (do not weaken):

- A provider 5xx is unknown acceptance: throw a generic error, never auto-resend.
- `creditsConsumed`/`llmCreditsForUsage` return `null` when usage or rates are
  unknown. Unknown usage settles as `pending_usage`; never treat null as 0 and
  never invent a bill.
- Output downloads stay guarded (allowlisted, size/type-checked) like the Kie
  implementation.
- Provider keys come from managed secrets first (`providerSecret`), env
  fallback second; never hardcode or log keys.

## Testing rules

- No paid provider calls for agent testing. Owner-triggered runs only; paid
  dispatch stays behind `STUDIO_RUNS_ENABLED`/`WORKFLOW_STARTS_ENABLED`.
- Verify UI work with inspected pixels on staging, not build/unit checks alone.
- Fresh-checkout builds only: build images from a `git archive` of the exact
  pushed commit and content-verify the built image before deploying (see
  `deploy-staging.md`).
