# Provider integration verification, 2026-10-29

No studio paid calls yet. STUDIO_AI_ENABLED remains false. Existing earlier US$5 staging permission is not repurposed for the new build's case-by-case test budgets.

Directly read API sources:
- https://docs.kie.ai/market/google/pro-image-to-image.md : exact model nano-banana-pro; image_input up to 8 URLs, 20000 prompt characters, resolution 1K/2K/4K, output_format explicit png/jpg. Multi-image ordered binding used for face/outfit. Provider adapter does not receive the meta-template.
- https://docs.kie.ai/market/bytedance/seedance-2.md : model bytedance/seedance-2; reference mode up to 9 images; first/last frame mode mutually exclusive with reference fields; generate_audio explicit false by default; duration 4-15 integer seconds, output 480p/720p/1080p. Default silent, visually legible scenes. Speech opt-in only.
- https://docs.kie.ai/market/common/get-task-detail : recordInfo response state/resultJson/resultUrls/creditsConsumed. Polling used until signed authenticated callback implementation exists. Do not restore the old unauthenticated callback.
- https://docs.kie.ai/market/bytedance/seedance-2-5.md read as alternate, not current adapter selection.
- https://kie.ai/pricing : model summary pricing only, not enough to budget a particular resolution/duration or text input/output. Need exact selected price row and total test scope before ask.
- https://kie.ai/terms-of-service : User Content ownership retained; license for operating/improving services. This does not clearly establish output commercial advertising/music sublicense rights. Customer-delivery rights unresolved, do not present as cleared.

Prompt-author stage is multimodal and stores template hash/version, image role/ID/version/hash bindings, author model, authored prompt. Execute stage resolves identical images, rejecting changed source content. Prompt generation itself is paid and must fit an approved test budget, not bypass it.

No new music provider/account adopted. Music first-cut layer and rights gate exist; a production-ready music source remains to be selected/cleared. Tests use original fixture media. Do not silently generate music through legacy assembly path.

Request timeout after provider submission is ambiguous, not proof of failure. Never automatically resubmit ambiguous createTask. Durable task state must preserve that uncertainty for reconciliation.

## 2026-10-29 bounded private-test adapter (not activated)

DeepSeek V4.1 Flash is not a safe default for this agent test: its official page warns chat-only/not adapted for agent use, and max_output_tokens has no effect (https://docs.kie.ai/market/deepseek-v4-1-flash).

Candidate text route is claude-sonnet-5 on https://api.kie.ai/claude/v1/messages, documented max_tokens, thinkingFlag:false and credits_consumed (https://docs.kie.ai/market/claude/claude-sonnet-5). Kie product rate is170input/855output credits per1M (https://kie.ai/claude-sonnet-5), 1credit approxUSD0.005. Image candidate nano-banana-pro1K,8refs,20kprompt,PNG, operator-listedUSD0.09/image (https://kie.ai/nano-banana-pro and https://docs.kie.ai/market/google/pro-image-to-image). Messages vision URL blocks follow upstream https://platform.claude.com/docs/en/build-with-claude/vision; exact Kie proxy compatibility is NOT yet tested. API documented output cap is not measured enforcement. Input/vision bound and verified per-call text ceiling still need proof. No fallback to unsupported Responses model.

Durable development spending guard separates provider cash cost from customer app-credit settlement. No grant is automatically created. It requires an enabled, expiring owner-bound USD budget row referencing original user authority, serializes reservations across calls, retains uncertain-call reservations, refuses duplicate attempts, records actual credits, disables all further spending on overrun and forbids video. Text calls additionally require explicitly verified cap configuration, absent by default. This guard prevents knowingly scheduling above the cap but cannot undo a provider overrun; verified call bounds remain a prerequisite.

No new budget row or schema deployed, no real provider calls made. User's conditional10-dollar budget currency remains pending. No top-up or new account authorized. Commercial generated-output rights are not established by the Kie terms page alone (https://kie.ai/terms-of-service); private fixture validation must not silently enable customer-facing commercial use.
