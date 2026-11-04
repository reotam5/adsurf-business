# Node Studio rebuild coordination

Base: 4320fb6. Staging only. Preserve old data/source. No paid provider calls, real charges, production changes or account sign-in settings changes.

Worktrees are isolated under /home/adsurfdev/adsurf-node-{ui,api,payments,integration}; branches revamp/node-{ui,api,payments,integration}. Worker commits reviewed and cherry-picked by integration lead. Worker may not edit another worktree.

UI owns apps/web. API owns apps/api/src/node-studio and db/node-studio-schema.ts. Billing owns apps/api/src/node-billing and db/node-billing-schema.ts. Lead owns server/auth integration, shared lockfile, deploy and migration wiring. Additive SQL per feature in its migration.sql. Do not run migration against production or old destructive schema reset.

Canonical prefix /api/studio. Workflow graph is React Flow nodes/edges. Node {id,type,position,data}; data {label,kind,modelId?,prompt?,parameters?,assetId?}. Workflow {id,name,ownerId,version,graph:{nodes,edges},visibility,priceCredits,createdAt,updatedAt}. Server validates graph, owner, connections, models, parameters. Save uses expectedVersion, conflict409. Restricted shared responses never contain graph, prompts, private URLs or node outputs.

Routes: GET catalog -> {models,nodeTypes}. GET/POST workflows -> {workflows}/{workflow}. GET/PUT workflows/:id -> {workflow}. PUT fields name?,graph?,expectedVersion. POST :id/copy. POST :id/publish {visibility:'private'|'public',priceCredits}. GET marketplace -> {workflows}. GET shared/:id -> {workflow,access:'anonymous'|'purchase_required'|'granted',canCopy}. POST workflows/:id/nodes/:nodeId/quote -> {quote:{id,credits,kieCredits,expiresAt,modelId}}. POST same/run {quoteId,idempotencyKey} -> {run}. GET runs/:id -> {run}. Errors {error:{code,message}} with properHTTPstatus.

Run {id,workflowId,nodeId,status:'queued'|'running'|'succeeded'|'failed',output?,error?,creditsCharged,createdAt}. Output truth and downstream stale state are distinct. No fake provider results or paid tests. Reuse auth.api.getSession({headers:req.headers}) and db from db/index.ts. Existing auth Google plus verified-email/password/ResendOTP remain intact.

Billing new tables separate old balances. Nominal1credit=JPY7; KIE5credits -> app1, ceil/min1. Full refund on failed generation. Fixed pack100/300/1000credits costJPY700/2100/7000. Monthly165/500/1650credits costJPY980/2980/9800 with10/30/100GB. Creator cashJPY = credits*7*80%, subscriptiondiscount absorbed by platform. Free/bonus paid-marketplace eligibility unresolved: fail closed for that policy, do not choose a standing rule. Quoting must be server authoritative and immutable, idempotent debit/refund under concurrent runs. Stage Stripe test-only, no live API operations.

Payment helper interface must be agreed before integration. Candidate quoteGeneration, reserveGeneration, settleGeneration and hasWorkflowPurchase; DI keeps backend independent. Preserve per-user ownership and external fetch/SSRF protections. Public report/moderation access must not grant content access.

Independent UI reviewer compares interaction and layout to official Flows references, own brand. Ready requires actual staging end-to-end free flows and inspected pixels, not build/unit checks alone. All PRD items are intended scope in dependency order; intermediate checkpoints are not ready claims.
