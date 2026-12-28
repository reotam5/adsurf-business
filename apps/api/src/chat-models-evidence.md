# LLM catalogue evidence record (fetched 2026-11-09)

Sources fetched: https://docs.kie.ai/llms.txt index, 44 model doc pages under
https://docs.kie.ai/market/**, kie.ai owner pages, https://kie.ai/pricing and
https://kie.ai/market/{openai,google,grok,anthropic,moonshot,deepseek} tables.
Raw captures retained by the qualifying agent (/tmp/kie-chat-1..9.txt doc
extractions, /tmp/kie-price-1..12.txt owner/market captures). Every
registry entry in chat-models.ts carries its own docs/owner/fetched fields.

## Provider-credits settlement (13 Claude models)

Response schema for POST /claude/v1/messages (every claude-* docs page,
e.g. https://docs.kie.ai/market/claude/claude-fable-5.md):

    credits_consumed:
      type: number
      description: Credits consumed by the request
      examples:
        - 0.25

CORRECTION (review 2026-11-09): `credits_consumed` is a DOCUMENTED property
of the response schema (description + example above), but the schema declares
NO `required` list - `x-apidog-orders` is field ordering, not a requirement
declaration. The only `required` lists on the page belong to the request
body (`model`, `messages`) and a tool-input example (`location`). Semantics
remain schema-documented ("Credits consumed by the request"), not
example-inferred, and settlement stays fail-closed: absent/invalid
credits_consumed -> pending_usage, never derived.
Because the provider renders this charge itself, cache reads and cache writes
are covered internally; the owner cards' input/output token rates (market
table on https://kie.ai/pricing, "from" rows = input rates) cannot be mapped
verifiably onto the 4-field usage object (input_tokens, output_tokens,
cache_creation_input_tokens, cache_read_input_tokens - quoted on
https://kie.ai/claude-fable-5: "Each response reports input_tokens,
output_tokens, cache_creation_input_tokens, and cache_read_input_tokens in
the usage object."). Settlement therefore uses credits_consumed exclusively;
token usage is parsed strictly for the record only.

## Hidden: published rates that responses cannot reconstruct

- GPT-5.5 / GPT-6 Luna / GPT-6.1 Sol / GPT-6.1 Terra: owner cards publish
  "Input / Cached Input / Cache Writes / Output" rates (e.g.
  https://kie.ai/gpt-6-1-terra: "Pricing: Input 60 credits / 1M tokens,
  Cached Input 3 credits / 1M tokens, Cache Writes 75 credits / 1M tokens,
  Output 300 credits / 1M tokens"), but the Responses usage object documents
  only input_tokens, output_tokens and input_tokens_details.cached_tokens.
  No field reports cache-write tokens, so the final charge cannot be
  reconstructed from the response.
- Grok 4.5 / 4.6 / 4.7: owner cards publish cached-input rates (e.g.
  https://kie.ai/grok-4-7: "Input 160 ... Cached Input 40 ... Output 480"),
  but the Responses usage example documents only
  `{ "total_tokens": 4490, "output_tokens": 47, "input_tokens": 4443 }`
  (https://docs.kie.ai/market/grok/grok-4-6). No cached split: billing all
  input at the full rate would silently assume zero cached tokens.
- GPT-5.6 Luna/Sol/Terra: family card (Input 280 / Cached 28 / Output 1680)
  conflicts with https://kie.ai/market/openai rows ($0.56/$3.36 per 1M).
- GPT-6 Sol: the combined owner page https://kie.ai/gpt-6-sol-and-luna shows
  only Luna's pricing card. GPT-6 Astra: no pricing card on
  https://kie.ai/gpt-6-astra.
- Discontinued (owner-page redirects, absent from market tables):
  gemini-2.5-pro -> Gemini 4 Argon (requested https://kie.ai/gemini-2-5-pro,
  served page titled "Gemini 4 Argon API"), gemini-3.5-flash -> 3.6,
  gemini-3.7-flash -> 3.8, grok-4-3 -> 4.7.
- Claude Fable 5.1: marketed (kie.ai market copy "14 models") but no docs
  page exists; wire contract unverifiable.

## Settings grounding (per family, quoted from docs pages)

- codex GPT (hidden today): reasoning.effort [low,medium,high,xhigh,max], default medium.
- grok (hidden today): reasoning.effort [low,medium,high,xhigh]; omitted = model chooses;
  "reasoning tokens are billed as output tokens"; "402/429 can come back with
  HTTP status 200, so check the response body".
- kimi: reasoning.effort [low,medium,high]; max_output_tokens/temperature/top_p
  explicitly NOT supported (https://docs.kie.ai/market/kimi/kimi-k3).
- deepseek: reasoning.effort [none,minimal,low,medium,high,xhigh,max].
- gpt-5-2 + gemini openai variants: reasoning_effort [low,high], default high.
- claude: thinkingFlag boolean; max_tokens is OPTIONAL with documented
  default 4096 ("Optional Claude output token limit. Leave empty to use the
  default of 4096") - the adapter OMITS it (no arbitrary cap, no invented
  higher bound); stream default true (we send stream:false).
- Web search tools documented for gpt-5-2, codex GPT, kimi and gemini
  (googleSearch), but NO page documents how search calls are billed, so no
  web-search setting is exposed (owner ruling 2026-11-09).

## Image input (all 22 registry models)

responses shapes: input_image parts in user messages (deepseek/kimi docs).
chat/completions: image_url parts (gpt-5-2, gemini docs). CORRECTION (review
2026-11-09): claude models have NO documented image input - the claude docs
pages show message content as string or generic structured blocks with no
image block type; the earlier image_url claim had been copied from Gemini
wording. supportsImages is now false for all 13 claude entries (a wrong
image claim risks a paid provider 400, which is not free). App-side
constraints (not provider claims): jpeg/png/webp/gif, <=32MiB each, at most
10 images.

## Review corrections applied 2026-11-09 (independent review round 1)

1. Kimi cache semantics: docs for kimi-k3 AND kimi-k3-1-pro state
   `input_tokens_details` is "Returned when a cache hit occurs." Both kimi
   entries therefore use cachedField "on-hit": an absent breakdown object is
   the documented no-hit case (cached = 0, explicit source semantics), while
   a present-but-malformed breakdown is still unknown usage -> pending_usage.
   DeepSeek stays "required": its docs show cached_tokens only in an example,
   with no absent-semantics statement - no analogy relaxation.
2. Claude image capability removed (see Image input section above).
3. credits_consumed corrected from "schema-required" to "documented property"
   (see Provider-credits section above); code unchanged (already fail-closed).
4. finalizeLlmIntent audit provenance now comes from the receipt
   (kieCreditsProvenance set at build time per registry settlement mode:
   provider_rendered vs derived_token_rates), not a hardcoded constant.
5. Claude max_tokens omitted (documented default 4096); stop_reason
   max_tokens remains a preserved-evidence nonpublishable completion.
6. Chat surface decoupled: CHAT_SURFACE_MODELS preserves the five baseline
   choices (deepseek-v4-1-flash + gpt-6.1-terra/gpt-6.1-sol/gpt-6-sol/
   gpt-6-luna on /codex/v1) independently of node billing qualification, and
   adds newly qualified Responses-shape models (kimi-k3, kimi-k3-1-pro).
   Chat list and chat-workflow resolution use the same list, so the route
   can no longer accept a model the workflow rejects. LIVE-CONTRACT GAP:
   the codex-family model strings are carried from the baseline working
   state with no fresh doc page pinning them and no paid probe - flagged to
   main for a verified re-check.
7. Promotional-rate expiry gating: gemini-4-argon ratesValidUntil
   2026-11-30T00:00:00Z (owner: "valid until Nov 30, 2026", no time stated,
   so the gate cuts at the start of the stated day UTC - conservative);
   gemini-3-6-flash 2026-12-31T06:00:00Z (owner: "50% OFF until Dec 31,
   2026 at 06:00 UTC"); gemini-3-8-flash has NO owner-stated expiry (rate
   from the kie.ai/market/gemini table), so no gate is set. Stale models
   leave the catalog at boot and are rejected at dispatch; llmCreditsForUsage
   refuses stale rates (null -> pending_usage). No silent stale-rate reuse.

## Re-review fix (2026-11-09, round 1 follow-up)

The claude no-image correction had also overwritten gemini-3-pro (identical
comment text, replaced globally). Restored: gemini-3-pro supportsImages is
true, grounded on its own docs page (docs.kie.ai/market/gemini/gemini-3-pro,
fetched 2026-11-09): "Multimodal - Text, image, video, audio and PDF input",
all media sent as image_url parts. capabilities.ts comment corrected to say
image_url applies to chat/completions only; claude-messages stays text-only.

## Media input sockets (2026-11-09, user direction: one socket per supported media format)

`supportsImages` is replaced by `mediaInputs: readonly LlmMediaInputKind[]`
("image" | "video" | "audio" | "document"), and capabilities/execution/UI
derive every media socket from it generically - no per-model branches, no
sockets for kinds the exact endpoint does not document.

Per-model grounding (docs.kie.ai pages re-fetched 2026-11-09 by the MED
task; captures retained in the task's run record):

- gemini-3-pro, gemini-3-1-pro, gemini-3-6-flash, gemini-3-8-flash,
  gemini-4-argon: each page carries the identical "Multimodal" card -
  "Text, image, video, audio and PDF input" - and states that every file
  type uses the same part shape: "images, videos, audio, PDFs, and other
  documents all use the same { type: 'image_url', image_url: { url: '...' } }
  structure". mediaInputs: all four kinds. "document" is scoped to PDF, the
  documented document type. The pages state NO per-format limits (codecs,
  containers, bytes, duration, count) and NO media-specific billing
  semantics, so none are invented: provider-side format/byte rules are not
  claimed, and media is never assumed free. Direct-Google limits (25MB
  inline, 20MB URL
  fetches, File API tiers) are NOT transplanted: Kie's proxy contract is
  the only source, and it documents none.
- deepseek-v4-1-flash, kimi-k3, kimi-k3-1-pro, gpt-5-2: image input only
  (each page's multimodal wording covers text+image; the Responses-shape
  docs show input_image parts only). mediaInputs: ["image"].
- claude (13 models): the claude docs pages document NO media input
  (review correction 2026-11-09 stands). mediaInputs: [].

MEDIA BILLING SEMANTICS (review 2026-11-09, HIS/main flag): NO Kie source
documents how video/audio/PDF input is billed - the docs pages carry no
billing statements, and the owner rate cards state token rates only.
Deriving a media run's charge from prompt_tokens x the text rate is an
UNPROVEN inference (the same inference the shipped image sockets rest on);
the support docs establish no exactness claim either way, and a missing
modality breakdown alone is not proof the cost differs. The documented
final-charge crosscheck is the provider-rendered credits_consumed:
schema-documented on the NON-streaming response for gemini-4-argon /
3-6-flash / 3-8-flash and kimi k3 / k3-1-pro; example-only for
gemini-3-1-pro and deepseek; streaming-only mention for gemini-3-pro;
absent for gpt-5-2. No settlement mode, socket, or billing policy
changed here: token-rates models keep settling from usage,
provider-credits models (claude) keep settling from credits_consumed,
exactly as before. An observation-only final-charge crosscheck was
evaluated and deliberately NOT shipped in this candidate (reviewer
direction 2026-11-09): populating provider credits on token-rates
models would silently reuse a settlement field through the
nonpublishable fallback path. Any crosscheck or mode change is a
separate fleet decision, independently reviewed, evidence first.

App-policy constraints (labeled as app policy, never provider claims):
per-role socket cap 10 (same precedent as images); LLM image rule
jpeg/png/webp/gif <=32MiB per file now applies uniformly to every
image-capable LLM (previously only deepseek carried an explicit rule);
document upload ceiling 32MiB. Document uploads (application/pdf, %PDF
magic) bypass the contained ffprobe pipeline entirely: identity is the
direct byte sha256, media metadata stays null (assetMediaMetadata honestly
returns null), and documents are excluded from behind-the-scenes
normalization. The upload response now carries the verified `kind` so the
editor never derives a kind from the declared mime prefix.

Legacy replay: pre-media run snapshots (images: [asset://...]) replay as
image refs; new snapshots carry ordered {kind, asset://id} media refs
(role order images, videos, audios, documents, then edge order), re-signed
fresh at dispatch with ownership/stale/kind-match re-verification. The
dispatch-side registry gate re-checks every queued kind against the current
registry before any provider call.

## Promotional-rate recheck (2026-12-28)

Owner pages fetched live this round (no paid calls, no credentials):
https://kie.ai/gemini-3-6-flash and https://kie.ai/market/google for the
Flash rows, https://kie.ai/gemini-4-argon for Argon.

- gemini-3-6-flash: unchanged and still inside its window. Owner text:
  "Input 45 credits / 1M tokens (~$0.225), Output 225 credits / 1M tokens
  (~$1.125) - both 70% below official pricing. Limited-Time Offer: 50% OFF
  until Dec 31, 2026 at 06:00 UTC (prices shown are discounted)." The market
  table lists the same $0.225/$1.125 against an official $0.75/$3.75. No
  post-promo number is published on the owner pages or the docs page, so the
  replacement card DERIVES from the page's own two statements: 50% off the
  shown 45/225 gives 90/450 credits/1M ($0.45/$2.25), and that is exactly
  60% of the $0.75/$3.75 official rate - the same 40%-below-official ratio
  Kie shows on its other Gemini chat rows. The card takes over at
  2026-12-31T06:00:00Z, the owner-stated instant.
- gemini-4-argon: the promo gate is REMOVED (user decision 2026-12-28,
  relayed by main). The owner page still states "these prices follow Google's
  promotional pricing and are valid until Nov 30, 2026" and still lists
  160/800 credits ($0.80/$4.00); the market table also still lists Argon at
  $0.80/$4.00 against an official $2/$10. Kie never published the $4/$20
  step that the 2026-11-27 candidate derived 320/1600 from, so that derived
  card is withdrawn. Kie is the seller we buy from: 160/800 is what we pay,
  so 160/800 is what we bill, with no validity window. A future Kie rate
  change lands as a dated card, never as a derived one.
- gemini-3-8-flash: untouched (45/225, no owner-stated expiry).
- No other registry model carries a promo window or a post-promo card.
- Prod state at recheck: GET https://adsurf.store/api/studio/catalog listed
  llm models deepseek-v4-1-flash, gemini-3-1-pro, gemini-3-6-flash and
  gemini-3-8-flash. Argon had already left the picker when its old gate
  passed on 2026-11-30; this change ends that.
