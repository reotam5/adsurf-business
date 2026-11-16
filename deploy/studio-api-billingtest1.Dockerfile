# One-line dist layer for staging image adsurf-dev-studio-api:sha-4b092d9-billingtest1.
# Applies the managed_payments[enabled]=false line from d95d6ec (apps/api/src/node-billing/money-stripe.ts:277)
# onto the sha-4b092d9 build to avoid a full image rebuild/transfer. A fresh build of d95d6ec or later supersedes this.
# Build: docker build -f deploy/studio-api-billingtest1.Dockerfile -t adsurf-dev-studio-api:sha-4b092d9-billingtest1 .
FROM adsurf-dev-studio-api:sha-4b092d9
RUN sed -i "s|                mode: \"payment\",|                mode: \"payment\",\n                managed_payments: { enabled: false },|" /app/apps/api/dist/node-billing/money-stripe.js && grep -c "managed_payments" /app/apps/api/dist/node-billing/money-stripe.js
