# Per-view continuity experiment

Status: developer experiment, not enabled in normal generation. No success claim.

## Source evidence versus design

The cafe source (67c4cd16-e76a-4c11-b6c5-59a0ec440eb6) visibly establishes left-side windows and tables, a rear oven, center-right wooden counter, and near-right black roaster. It does not establish exact dimensions, the unseen entrance wall, backs of fixtures, or hidden shelving. Coordinates for a continuity scaffold are designed estimates and must never be described as a recovered floor plan.

The original template explicitly permits conservative inference, not major new fixtures. It requires panel order: source wide, reverse, overhead, left, right, detail. A camera guide is a design constraint, not evidence that a generated image obeys it.

## Different generation strategy

1. Version visible anchors and record unknown areas explicitly.
2. Fix a conservative designed coordinate layout. No new oven, shelf or door.
3. Derive six camera guides and object-specific screen-side and depth expectations.
4. Generate one view at a time from original appearance reference plus the guide. Never use a failed candidate as identity source. Quote each optional step before accepting execution.
5. Inspect that view against visible identity, required camera orientation, and designed depth/side expectations. Missing evidence blocks, even if a general reviewer says pass.
6. Retain passing view bytes and hashes; repair only failed view. Bound attempts and uncertain submissions using existing paid-call machinery.
7. Assemble only six inspected views in exact template order. Preserve a manifest and unknowns. Assembly does not approve the asset or imply factual reconstruction.

## Current implementation

spatial-contract.ts computes camera relationships and rejects incomplete evidence. spatial-sheet.ts binds evidence to image SHA256 and only then uses deterministic equal-cell composition. Neither is connected to paid execution yet. Prototype blockout framing is diagnostic only and has occlusions; it is not a validated guide or final asset.

## Props

Carrier: preserve the established blank kraft material, silhouette and handle aperture. Inspect each panel aperture, not just number of panels. Bread: preserve the actual braid; repeated oblique views do not establish requested profile coverage. Cup: round blank body may legitimately share silhouettes; only visible aperture/seam/camera evidence can establish direction. Never invent features to make views different.

A full-sheet reroll discards passing parts and reintroduces drift. Next implementation is a per-panel manifest with frozen passing image hashes, targeted failed-slot replacement and a bounded step quote. Existing full-sheet generation remains unchanged until new execution and billing semantics are tested.

## Remaining limits

A flat single photo cannot prove hidden room geometry. A designed consistent room can be produced, but unseen surfaces remain design choices. Geometry preservation through image-to-image generation is unproven. If a model ignores the guide, stop rather than spending through similar retries. No video or production deployment is part of this experiment.
