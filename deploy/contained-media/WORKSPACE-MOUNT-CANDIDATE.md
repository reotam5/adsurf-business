# Optional disk mount preparation, not installed

media-workspace-mount-prepare.py and adsurf-dev-media-workspace.service are source candidates. The normal installer does not install or enable this unit. If separately reviewed and installed, it is optional Before=docker.service without Requires or RequiredBy on Docker/API. Failure cannot prevent unrelated API startup: compose per-job guards refuse unsafe/missing mount state.

Actual host qualification manually ran the root candidate preparer: exact root maintenance lock inode2049:153369 and UID/GID10001 mode0700workspace /var/lib/adsurf-dev-media-api-work self-bind rw,noexec,nosuid,nodev. This mount will not survive reboot without configured boot preparation. No actual host reboot was authorized or done. Do not assume the existing disabled compose/probe units restart at boot.

Candidate API override remains a separate proposal with init:true/FD9 shared lock and exact root maintenance directory RO bind. The active API still uses its prior image/entrypoint and has no writable /tmp. Live API replacement needs a quiet window and approval. Exact candidate override was qualified only in isolated project with image-tag delta to streaming qualification image, not rolled out.

Do not replace or truncate api.lock. Offline cleanup requires exact stopped API/image, no peer API, free host broker lease, exclusive maintenance lock. Stops are termination, not drain: verify exact broker/probe/API/PUT state before deleting any own partial. A child may inherit FD9 and keep cleanup blocked safely. No automatic alert transport or capacity guarantee is installed.

Streaming file publication removes the compose output buffer/copy pair, but does not fix retained broker+API+probe triple disk copies. See media-nearcap-budget.md. Full512MiB output and max2GiB input qualification remain blocked by actual disk budget. No cap/reserve/timeouts or user financial policies changed.
