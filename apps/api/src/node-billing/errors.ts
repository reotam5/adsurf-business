export class BillingError extends Error {
  code: string;

  statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const billingErrorBody = (e: BillingError) => ({ error: { code: e.code, message: e.message } });

// Webhook outcome classification (lead review 2026-11-04): a PERMANENT failure can never be
// fixed by retrying the same event (validation/binding/staleness) -> record + 200 skip, never
// grant. A TRANSIENT failure (commit-ordering race, internal/Stripe API error) -> 500 so
// Stripe retries; idempotency keys make reprocessing safe.
export class WebhookPermanent extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export class WebhookTransient extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
