# Provisioning: Local in-browser transcription (VED Local mode)

## Runtime
- Node v26.12.1, npm 11.20.0 (validation host: macOS arm64 dev machine)
- @huggingface/transformers 3.8.1 (dependency of packages/opencut-core, per its package.json)
- onnxruntime-web 1.22.0-dev.20250409-89f8206ba4 (transitive dependency pinned by @huggingface/transformers 3.8.1; resolved version recorded in the included root package-lock.json)
- Browser: Chromium-family with WASM SIMD + threaded workers (SharedArrayBuffer); validation was Playwright-driven Chromium at viewports 375 / 800 / 1920.

## Model assets (NOT in this archive; ~299 MB)
- Model: onnx-community/whisper-small on Hugging Face, revision 36050c46d777d46dc4b5f43f6d90574fc38f8732 - q4-quantized ONNX export of openai/whisper-small for Transformers.js.
- Authoritative file list: docs/ved-local-models-manifest.json IN THIS REPO. It records the revision, 14 source URLs and per-file SHA256 hashes. Download or copy those 14 files under apps/web/public/ved-local-models/onnx-community/whisper-small/ (the Vite public path).
- Worker pins: env.allowRemoteModels = false (never fetch from a model CDN), model id onnx-community/whisper-small only, env.localModelPath = '/ved-local-models/'.
- Reference hashes for the load-bearing files, as validated on the dev host:
  - onnx/encoder_model_q4.onnx (66,182,104 bytes): 9f088ad0fe15ba2cf094c9fb22ac7fe1111fc9ef317c1e4d1f6a3bca38a931ba
  - onnx/decoder_model_merged_q4.onnx (233,149,327 bytes): 795c61b344576719c2b249cc9911c78b4cc552c8c6a5407be21a3380a0791b13
  - tokenizer.json: 27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566
  - config.json: 457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18
  - preprocessor_config.json: a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d
  - quantize_config.json: 6e0e27f293a5c17ff2ca8046f06079c0120aa2ede6456faac8ec4b3203471a55

## ORT WASM runtime assets (NOT in this archive)
- The worker resolves the ONNX Runtime Web WASM pair relative to its own module:
  new URL('./ved-local-runtime/ort-wasm-simd-threaded.jsep.mjs' / '.wasm', import.meta.url).
  Therefore copy the two files from the onnxruntime-web dist into
  apps/web/src/editor/ved-local-runtime/ BEFORE dev or build, so Vite bundles them from source:
  - ort-wasm-simd-threaded.jsep.mjs: 08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9
  - ort-wasm-simd-threaded.jsep.wasm: c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39
- No separate asset server or port is required. (An earlier spike used apps/web/public/ved11-asr-runtime/ and a temporary static server on port 5625; the current worker does not use either.)

## Setup commands
1. Apply this overlay onto a current repo checkout: the overlay/ tree is repo-relative; copy it over the checkout root.
2. npm install at the repo root (npm workspaces; use the included package-lock.json).
3. Provision the model per manifests/verified-small-manifest.json into apps/web/public/ved-local-models/onnx-community/whisper-small/; verify with shasum -a 256 before first run.
4. Copy the ORT jsep pair into apps/web/src/editor/ved-local-runtime/ (hashes above).
5. Dev servers (repo dev config on the validation host): web/Vite 5621, API 5622, Postgres 5623, S3 mock 5624.
6. Production-style build: npm run build -w @adsurf/web (about 2 minutes on the validation host). Note: Vite dev serves apps/web/src live, but packages/opencut-core is consumed from its built dist - after editing core src, rebuild before the UI reflects it.

## License caveat
Observed license metadata, recorded without claiming legal certainty:
- openai/whisper-small: OpenAI code and weights are MIT-licensed upstream.
- The original Hugging Face repo metadata is Apache-2.0.
- The onnx-community ONNX conversion is not published by OpenAI and carries no clear conversion license card; its redistribution status is unverified.
- Runtime libraries, grounded in the installed packages: @huggingface/transformers 3.8.1 is Apache-2.0 per its bundled LICENSE file; onnxruntime-web 1.22.0-dev.20250409-89f8206ba4 declares MIT in its package.json (the package ships no LICENSE file).
Runtime performs no CDN fetches (allowRemoteModels = false); all model and WASM assets must be provisioned locally and hash-verified as above. This section is a record of observed metadata, not legal advice.
