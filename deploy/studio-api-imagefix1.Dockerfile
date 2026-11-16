# One-line dist layer for staging image adsurf-dev-studio-api:sha-4b092d9-billingtest1-imagefix1.
# Fixes the paid-dispatch provider lookup in startNodeRun (apps/api/src/node-studio/execution.ts:956):
# the provider must be resolved by the run's PUBLIC catalog model id (run.modelId, e.g. "gpt-4o-image"),
# not the provider WIRE id (task.model, e.g. "4o-image-api") - the catalog is keyed by public ids, so the
# old lookup returned undefined and threw TypeError "Cannot read properties of undefined (reading 'provider')"
# BEFORE any provider call (no task created, no charge). Image models were the only public/wire id mismatch.
# A fresh build of the fix commit or later supersedes this layer.
# Build: docker build -f deploy/studio-api-imagefix1.Dockerfile -t adsurf-dev-studio-api:sha-4b092d9-billingtest1-imagefix1 .
FROM adsurf-dev-studio-api:sha-4b092d9-billingtest1
RUN sed -i 's|providerFor(studioModel(task\.model))|providerFor(studioModel(run.modelId ?? ""))|' /app/apps/api/dist/node-studio/execution.js \
 && ! grep -n 'studioModel(task' /app/apps/api/dist/node-studio/execution.js \
 && grep -c 'studioModel(run.modelId ?? "")' /app/apps/api/dist/node-studio/execution.js
