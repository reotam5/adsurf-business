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
