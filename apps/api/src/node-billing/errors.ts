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
