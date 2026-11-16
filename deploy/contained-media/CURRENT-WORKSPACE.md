# Current DEV workspace contract

The API needs the off-gate workspace override appended LAST in every recreation.
Omitting it silently loses the private mounted workspace and maintenance lock.

`deploy/api-workspace-off.override.yml` does not change images or enable execution.
The host direct-PG environment file is root-owned mode 0600 and is never committed.
It must point to the exact DEV database on a shared Docker network, not production.

Run `python3 deploy/contained-media/compose-readiness.py` against the live container.
All configuration checks must pass. Disk minimum is not maximum-input capacity:
the current algorithm reserves 4 GiB plus max(2*inputs+output, inputs+3*output).
The fixed output envelope remains 512 MiB. Recheck actual input bytes, physical
free space and all participants before a job. Other writers can consume shared
space after admission. No universal concurrency or maximum-capacity claim follows.

Public API identity after applying this contract on Nov 5 2026:
image 9d16dcc7e20d39a41f349f846f6449f006c866bf2253c7ce6cb791f3c326aca7,
start 2026-11-05T21:16:24.882032869Z. All execution/storage/payment gates stayed off.
The web image remained 05f884d14a1accb66c45a195338adf0003bf7c5d2026d426eb3c03db23408748.

Production API and worker were removed under the owner's downtime permission.
Data, source, configuration, DB, Caddy and web remain. Their exact OCI images and
private runtime configuration have verified off-host recovery copies. Do not
prune persistent data or treat successful archive verification as a runtime
restore test. Restoring images will consume some of the recovered disk headroom.


Nov 5 14:32 manual generation update: canonical 9d80c54240c603262fa68010352bb28287a7bb34.
API image a9f54187ec3a708d1525f43c76152421d87ed59d65001c9308fcec608d915679.
Append deploy/manual-generation.override.yml LAST after workspace override.
RUNS/WORKFLOW_STARTS/BACKGROUND/COMPOSE are 1 for explicit user-initiated generation.
CHAT_IMAGE is 0. Stripe effects/webhooks/marketplace/Files/uploads/asset copies,
cleanup/retention/lapse/owner sweeps stay off. New cleanup code fails closed when
unset or not 1. Run compose-readiness.py --manual-generation for this live mode;
old off-gate mode intentionally flags the three enabled execution gates.
No paid provider test was performed. Public ordinary sign-in remains needed for
full public UI qualification. Private contained compose success is bounded, not
max-input capacity or a substitute for public generation proof.
