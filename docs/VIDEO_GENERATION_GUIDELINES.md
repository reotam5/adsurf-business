# Video generation behavior

Last verified against production configuration and the worker implementation on 2026-10-25. `apps/api/src/worker.ts` and the deployed `KIE_VIDEO_MODEL` value are the source of truth; provider models and options can change independently of this document.

## Current production path

The live `KIE_VIDEO_MODEL` is `bytedance/seedance-2-5`. The API reserves credits and creates one generation for the complete ad. The worker turns the saved plan's scene beats into one timed prompt, selects the saved reference images, and submits one Kie video task. The request enables audio generation. This active model branch does not submit a separate TTS, lip-sync, voice-sample, or sample-audio task.

Scenes in the plan describe beats in the complete ad. They are not independent provider video jobs in this path. Keep the product script, spoken content, and the intended action clear in the prompt. Do not invent product claims, prices, reviews, or user experiences. Kana or romaji reading aids in the saved plan are pronunciation hints, not extra lines to speak.

## Durable job and result flow

1. The API checks available credits and creates a reservation before queueing billable generation.
2. The worker claims the queued job, submits it to Kie, and stores the provider task ID and state on the generation.
3. The worker reconciles the task status. A successful Kie status is not yet a successful app generation.
4. The worker downloads the provider result, writes it to private R2 storage, and marks the generation complete.
5. Credit settlement uses provider-reported usage. Unused reservation is returned; failed work is settled/refunded according to recorded provider cost.

If the provider says `success` but the app reports failure, check the provider task ID and status, result URL fetch, R2 upload, `outputKey`, generation state, worker error, and credit settlement in that order. The app's API health route is `/api/health`; Kie callbacks use `/api/kie/video-callback`, and the worker also reconciles active tasks.

## Older and alternate paths

The worker retains branches for alternate/older model IDs. Some of those branches create separate speech or lip-sync tasks. There is also an assembly job that can generate BGM or sound effects and combine existing clips with FFmpeg. These paths are not evidence that a separate speech-audio task is being created for the active Seedance generation.

Before diagnosing audio, duration, or image-reference behavior, inspect the affected generation's saved `model`, the job type, and its provider state. Do not infer the live path from an old error message, dormant schema columns, or an unused model branch. Confirm the current production model from the server's `KIE_VIDEO_MODEL` setting without printing other `.env` values.

## References in source

- `apps/api/src/server.ts`: generation endpoint, credit reservation, generation row creation, and Kie callback route.
- `apps/api/src/worker.ts`: prompt assembly, Kie task submission, status reconciliation, R2 output storage, settlement, and legacy assembly paths.
- `apps/api/src/credit-reservations.ts`: reservation, refund, and actual-usage settlement.
- `docs/ARCHITECTURE.md`: production topology, SSH access, deployment, and troubleshooting.
