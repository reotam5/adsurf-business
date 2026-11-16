# image-registry generator

Owns `apps/api/src/image-models.ts`. The file is generated; edit these sources and regenerate, never the output.

## Pipeline

1. `catalogue-raw.json` — frozen extraction of kie.ai docs pages (67 pages, dumped 2026-11-08). This is the provenance evidence for every field. `extract3.py` is the reference extractor that produced it from raw docs-page dumps; it stays here for future refreshes.
2. `gen-registry.py` — validates the catalogue (duplicate ids, missing provider models, missing pricing), derives per-model defs (input dims, per-mode scoping, declarative advanced params, unsupported modes), and writes `registry-defs.json`. Verified owner-page prices live in `PRICING_TABLE` inside this file; a priced dimension without a documented default raises `resolutionRequired`/`qualityRequired` so the picker forces an explicit choice and the quote fails closed.
3. `logic.ts` — runtime logic (types, validation, task building) copied verbatim into the output.
4. `emit-ts.py` — assembles header + defs + `logic.ts` into `apps/api/src/image-models.ts`.

## Refresh

To add or update models: re-dump the kie.ai docs pages, re-run `extract3.py` to rebuild `catalogue-raw.json`, update `PRICING_TABLE` from the model owner pages (per-variant `pricingDesc` JSON, not the family summary), then run:

```
python3 gen-registry.py   # hard-fails on catalogue inconsistencies
python3 emit-ts.py        # rewrites apps/api/src/image-models.ts
```

Then run the repo typecheck (`apps/api`: `npx tsc -p tsconfig.json --noEmit`) and the smoke suites before committing.
