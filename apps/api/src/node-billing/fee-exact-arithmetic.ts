/**
 * Exact fee arithmetic kernel (BIL #12, P3 bounded per HIS 05:09:31+05:15:13).
 * NEW FILE - inert PREP-phase source. Finite typed operations ONLY. Units
 * invariant (non-attestable): 1 USD minor (cent) = 10,000 USD micros.
 * All math BigInt; Number only at checked boundaries.
 */
import { BillingError } from "./errors.js";

export const USD_MICROS_PER_MINOR = 10_000n;

const fail = (): never => {
  throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
};

/** Exact rational; num >= 0, den > 0. */
export interface ExactRatio {
  readonly num: bigint;
  readonly den: bigint;
}

function requireRatio(r: ExactRatio): void {
  if (!r || typeof r !== "object") fail();
  if (typeof r.num !== "bigint" || typeof r.den !== "bigint" || r.num < 0n || r.den <= 0n) fail();
}

export function makeRatio(num: bigint, den: bigint): ExactRatio {
  if (typeof num !== "bigint" || typeof den !== "bigint" || num < 0n || den <= 0n) fail();
  return { num, den };
}

/** Positive-only conversion ratio (currency factors are never 0). */
export function makeConversionRatio(num: bigint, den: bigint): ExactRatio {
  if (typeof num !== "bigint" || typeof den !== "bigint" || num <= 0n || den <= 0n) fail();
  return { num, den };
}

const MAX_OPERAND = 1n << 53n;

function requireAmount(amount: bigint): void {
  if (typeof amount !== "bigint" || amount < 0n || amount > MAX_OPERAND) fail();
}

/** amount * num / den with ONE explicit half-up rounding at this operation's
 * provider-defined boundary. Full operand validation (HIS #6/#7). */
export function mulRatioHalfUp(amount: bigint, r: ExactRatio): bigint {
  requireAmount(amount);
  requireRatio(r);
  if (r.num > MAX_OPERAND || r.den > MAX_OPERAND) fail();
  if (amount === 0n || r.num === 0n) return 0n;
  if (amount > (1n << 62n) / r.num) fail();
  const num = amount * r.num;
  return (2n * num + r.den) / (2n * r.den);
}

/** basis-points percent of an explicit base amount; zero rate = zero fee,
 * base still validated first (HIS #7). */
export function percentOfBpsHalfUp(baseAmountMicros: bigint, bps: bigint): bigint {
  requireAmount(baseAmountMicros);
  if (typeof bps !== "bigint" || bps < 0n || bps > 10_000n) fail();
  if (bps === 0n) return 0n;
  return mulRatioHalfUp(baseAmountMicros, { num: bps, den: 10_000n });
}

/** USD flat minor -> USD micros via the fixed units constant (not attested). */
export function usdMinorToMicros(flatMinor: bigint): bigint {
  requireAmount(flatMinor);
  return flatMinor * USD_MICROS_PER_MINOR;
}

/** Non-USD flat minor -> USD micros through an evidenced positive ratio;
 * ratio fully validated BEFORE any member access (HIS #7). */
export function convertMinorHalfUp(flatMinor: bigint, microsPerMinor: ExactRatio): bigint {
  requireAmount(flatMinor);
  requireRatio(microsPerMinor);
  if (microsPerMinor.num === 0n) fail(); // conversion factors are positive
  return mulRatioHalfUp(flatMinor, microsPerMinor);
}

/** Checked boundary conversions; the only BigInt <-> Number paths. */
export function toSafeNumber(v: bigint): number {
  if (typeof v !== "bigint") fail();
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) fail();
  return Number(v);
}

export function toBigIntChecked(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d{1,18}$/.test(v)) return BigInt(v);
  return fail();
}
