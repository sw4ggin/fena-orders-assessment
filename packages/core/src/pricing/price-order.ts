import type { Category } from '@fena/shared';
import { DomainError } from '../errors';
import { applyBasisPoints, assertMinor } from './money';

export interface PricingLineInput {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
}

export interface PricingCoupon {
  code: string;
  discountBp: number;
  /** null = applies to every line. */
  category: Category | null;
}

export interface PricedLine extends PricingLineInput {
  netMinor: number;
  discountMinor: number;
  vatMinor: number;
  grossMinor: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  coupon: PricingCoupon | null;
  vatRateBp: number;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

/**
 * The single pricing rule (docs/DECISIONS.md #14), used by both quote and order creation.
 * Pure: no I/O, no clock, no floats.
 *
 * Per line: net = unit × qty → discount = round(net × coupon%) if the coupon applies to the line
 * → VAT = round((net − discount) × rate) → gross = net − discount + VAT.
 * Order totals are the sums of the line amounts, so every line on a receipt adds up on its own.
 */
export function priceOrder(input: {
  lines: PricingLineInput[];
  coupon: PricingCoupon | null;
  vatRateBp: number;
}): PricedOrder {
  const { coupon, vatRateBp } = input;
  if (input.lines.length === 0) throw new RangeError('An order needs at least one line');

  const appliesTo = (line: PricingLineInput) =>
    coupon !== null && (coupon.category === null || coupon.category === line.category);

  if (coupon && !input.lines.some(appliesTo)) {
    throw new DomainError(
      'COUPON_NOT_APPLICABLE',
      `Coupon ${coupon.code} only applies to ${coupon.category} products, and none are in the order`,
      { couponCode: coupon.code, category: coupon.category },
    );
  }

  const lines = input.lines.map((line): PricedLine => {
    assertMinor(line.unitPriceMinor, 'unitPriceMinor');
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError(`quantity must be a positive integer, got ${line.quantity}`);
    }
    const netMinor = line.unitPriceMinor * line.quantity;
    assertMinor(netMinor, 'line net');
    const discountMinor = appliesTo(line) ? applyBasisPoints(netMinor, coupon!.discountBp) : 0;
    const vatMinor = applyBasisPoints(netMinor - discountMinor, vatRateBp);
    return {
      ...line,
      netMinor,
      discountMinor,
      vatMinor,
      grossMinor: netMinor - discountMinor + vatMinor,
    };
  });

  const sum = (pick: (l: PricedLine) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  return {
    lines,
    coupon,
    vatRateBp,
    subtotalMinor: sum((l) => l.netMinor),
    discountMinor: sum((l) => l.discountMinor),
    vatMinor: sum((l) => l.vatMinor),
    totalMinor: sum((l) => l.grossMinor),
  };
}
