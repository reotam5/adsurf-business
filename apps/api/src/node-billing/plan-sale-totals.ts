// USD prices bind the pre-tax service amount. Automatic tax may increase the paid
// total, but discounts, shipping, balance adjustments and credits are not sold here.
const money = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const zero = (n: unknown) => n === undefined || n === null || n === 0;
const empty = (n: unknown) => n === undefined || n === null || (Array.isArray(n) && n.length === 0);

export function saleCheckoutAmountMatches(session: any, base: number): boolean {
  if (!money(base) || !money(session.amount_total)) return false;
  // Legacy no-tax events carry only total. Never permit a larger total this way.
  if (session.amount_subtotal == null && session.total_details == null) return session.amount_total === base;
  const d = session.total_details;
  return (
    session.amount_subtotal === base &&
    d &&
    money(d.amount_tax) &&
    zero(d.amount_discount) &&
    zero(d.amount_shipping) &&
    session.amount_total === base + d.amount_tax &&
    (d.amount_tax === 0 || (session.automatic_tax?.enabled === true && session.automatic_tax?.status === "complete"))
  );
}

export function saleInvoiceAmountMatches(invoice: any, base: number): boolean {
  if (!money(base) || !money(invoice.amount_paid)) return false;
  // Preserve exact-base historical fixtures/events. Any supplied total must agree.
  if (invoice.total == null) return invoice.amount_paid === base;
  if (
    invoice.amount_paid !== invoice.total ||
    !money(invoice.total) ||
    invoice.subtotal !== base ||
    invoice.total_excluding_tax !== base ||
    invoice.subtotal_excluding_tax !== base ||
    !zero(invoice.amount_shipping) ||
    !zero(invoice.starting_balance) ||
    !zero(invoice.pre_payment_credit_notes_amount) ||
    !zero(invoice.post_payment_credit_notes_amount) ||
    !empty(invoice.total_discount_amounts) ||
    !empty(invoice.total_pretax_credit_amounts)
  )
    return false;
  if (invoice.amount_due !== invoice.total || invoice.amount_remaining !== 0) return false;
  const taxes = invoice.total_taxes ?? invoice.total_tax_amounts;
  if (
    !Array.isArray(taxes) ||
    taxes.some(
      (t: any) =>
        !money(t.amount) || (t.tax_behavior !== undefined && t.tax_behavior !== "exclusive") || t.inclusive === true,
    )
  )
    return false;
  const tax = taxes.reduce((n: number, t: any) => n + t.amount, 0);
  return (
    Number.isSafeInteger(tax) &&
    invoice.total === base + tax &&
    (tax === 0 || (invoice.automatic_tax?.enabled === true && invoice.automatic_tax?.status === "complete"))
  );
}

// Pack totals bind to the owner-settled tax posture (BILLING_POLICY.packTaxPosture, catalog.ts).
// "pre_tax_automatic": the pack price is the PRE-TAX amount; verified automatic tax may add to
// the paid total - exactly the subscription-lane rule above. Any other/unset posture matches
// NOTHING (fail closed): no grant path may assume a tax posture the owner has not set.
export function packAmountMatches(session: any, baseMinor: number, posture: string | null): boolean {
  if (posture !== "pre_tax_automatic") return false;
  return saleCheckoutAmountMatches(session, baseMinor);
}

// Sole pack line must agree with the already-verified exclusive-tax session.
export function packLineMatches(line: any, session: any, priceId: string, base: number): boolean {
  const tax = session.total_details?.amount_tax ?? 0;
  return (
    !!line &&
    line.quantity === 1 &&
    line.price?.id === priceId &&
    line.currency === "usd" &&
    money(line.amount_subtotal) &&
    line.amount_subtotal === base &&
    money(line.amount_tax) &&
    line.amount_tax === tax &&
    zero(line.amount_discount) &&
    money(line.amount_total) &&
    line.amount_total === base + tax &&
    line.amount_total === session.amount_total
  );
}
