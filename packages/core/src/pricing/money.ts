/** 100% in basis points. */
export const BP_SCALE = 10_000;

/**
 * `amount × bp / 10 000`, rounded half-up to a whole minor unit, in integer arithmetic only.
 * Example: 499 × 2000 bp (20%) = 99.8 → 100; 1450 × 500 bp (5%) = 72.5 → 73.
 * Amounts here are never negative, so "half-up" and "half away from zero" agree.
 */
export function applyBasisPoints(amountMinor: number, bp: number): number {
  assertMinor(amountMinor, 'amount');
  if (!Number.isInteger(bp) || bp < 0 || bp > BP_SCALE) {
    throw new RangeError(`Basis points must be an integer in 0..${BP_SCALE}, got ${bp}`);
  }
  const scaled = amountMinor * bp;
  if (!Number.isSafeInteger(scaled + BP_SCALE / 2)) {
    throw new RangeError(`Amount ${amountMinor} is too large to price safely`);
  }
  return Math.floor((scaled + BP_SCALE / 2) / BP_SCALE);
}

export function assertMinor(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer in minor units, got ${value}`);
  }
}
