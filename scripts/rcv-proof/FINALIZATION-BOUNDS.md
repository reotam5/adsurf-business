HISTORICAL CANDIDATE NOTES. Current timeout, worker-only dispatch and recovery_required semantics supersede the old 120s/failed/150s descriptions below. See CURRENT-REVISION.md. Prior proof is not fresh qualification of this revision.

# Finalization retry bounds follow-up

No installation or shared writes. Finalization errors now persist attempts, next-at, blocked state and a distinct `llm_finalization_blocked:<code>` or `llm_finalization_retry:<code>` marker using the existing reconcile fields. Recognized HTTP-like 4xx errors block immediately as nontransient; other errors back off exponentially and block at six. Completed output and known refusal intent remain untouched. Money state is not invented. Success resets retry metadata only after idempotent settlement and publication.

Actual isolated faults:

- Run a3a78697-fac4-4d59-ae36-e81f76f5f9fe had its synthetic ticket reference changed to a nonexistent ID before dispatch. Final response bytes persisted; ticket_not_found caused attempts=1, blocked=true, status remained running, charge=0. Restart left attempts unchanged. Restoring the original synthetic ticket and explicitly clearing block/next-at allowed recovery: same text succeeded, one credit, exactly one debit ledger row, retry fields cleared. No provider resend.
- Run 028bb7dd-6f95-4010-83eb-8b00fde0550d had its synthetic ticket marked refunded before dispatch. Original bytes persisted, ticket_already_refunded caused immediate durable block, 0 charge, 0 debit rows. Restart did not retry. Explicit unblock without changing the refunded ticket caused one safe attempt then blocked again at attempts=2, still 0 charge. Ticket was never reopened, no fabricated successful publication.

The missing-ticket repair/unblock was synthetic fixture administration only, not a product auto-repair path or permission to alter real billing. Operator review remains necessary before clearing a real block. No user-facing refund or charge claim is inferred from the receipt.

Direct DB target validation is now a one-time `preflightLlmExecutor()` call before starting the worker runner. Equality remains database name, server address and port. Missing URL produced actionable fail-closed text before startup. Aliases/proxies can report differing backend addresses; error explicitly asks to verify routing and avoids silent relaxation. Ownership sessions continue to use the same preflighted URL for that process.

TypeScript and diff checks pass. Earlier review faults and limitations remain documented in REVIEW-FIXES.md. This follow-up is not proof that a paid call succeeded, and does not change the no-paid-testing restriction.
