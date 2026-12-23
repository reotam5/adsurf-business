# DEV host operator: prepared, not operationally qualified

Installed runtime must have qualified candidate API image before wrapper use. Current API image pin is observed current staging, not candidate approval. Update only in the reviewed rollout.

Snapshot the observed run UUID, lease UUID, owner UUID and full API container ID before intervention. Stop that exact API container and retain it. Do not rm or compose-recreate first. Resume takes explicit run, lease, owner, old ID, actor. It refuses changed owner/lease and live or mismatched containers. Recreate API only after checked wrapper completes. The sixth PUT is the final once-only extension, not an unlimited retry.

Prepare /etc/adsurf-dev-media/http.env as root 0600 from owner-approved DEV environment; no plaintext is printed or passed through conversation. Root-only immutable ancestors required. Current source .env.dev live stat was root0600 with root0755 parents, but dedicated fixed installed copy separates review boundary. Never relax trusted-path checks to follow mutable config.

Helper only uses configured DEV network. Actual R2 canary egress requires qualification; failures refuse resume. No Docker access goes to API. Legacy privileged renderer remains outside this route and must stay unreachable.

Close-terminal and list are now source candidates routed through the same checked host wrapper. They are not installed or operationally qualified. List does not require an API stop; terminalclose also needs no API stop. Only resume requires verified stopped old incarnation. Do not treat Node CLI availability as checked production operation. No auto operator or on-call transport is promised.

## Supported CLI shapes (source candidate)

- `compose-operator.py list`: no API stop, run or lease arguments; shows unresolved run alerts AND object-cleanup alerts. Read only. Includes retained deleted-run alerts through LEFT JOIN.
- `compose-operator.py close-terminal RUN LEASE OWNER ACTOR REASON`: no API stop; verifies exact current host terminal/quiescence plus DB owner/lease CAS, records reason and resolves this run's alerts only.
- `compose-operator.py resume RUN LEASE OWNER OLD_FULL_ID ACTOR`: stop and retain old API required, exact container identity/image checked; once-only sixth PUT. Recreate only afterward.

Object-cleanup alerts are visible, but not resolved by run close. Their separate bounded-cleanup/manual evidence path remains required; this wrapper does not invent a reset.
