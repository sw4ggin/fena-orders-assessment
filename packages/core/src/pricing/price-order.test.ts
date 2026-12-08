import { describe, expect, it } from 'vitest';
import { DomainError } from '../errors';
import { applyBasisPoints } from './money';
import { priceOrder, type PricingCoupon, type PricingLineInput } from './price-order';

const GB_VAT = 2000;
const IE_VAT = 2300;

const line = (overrides: Partial<PricingLineInput> = {}): PricingLineInput => ({
  productId: 'p',
  productName: 'Product',
  category: null,
  unitPriceMinor: 1000,
  quantity: 1,
  ...overrides,
});

const coupon = (overrides: Partial<PricingCoupon> = {}): PricingCoupon => ({
  code: 'C',
  discountBp: 1000,
  category: null,
  ...overrides,
});

describe('applyBasisPoints (half-up, integer only)', () => {
  it.each([
    [499, 2000, 100], // 99.8 → 100
    [1450, 500, 73], // 72.5 → 73 (exact half goes up)
    [1250, 1000, 125], // exact
    [1, 2000, 0], // 0.2 → 0
    [3, 2000, 1], // 0.6 → 1
    [0, 2300, 0],
    [12345, 10000, 12345], // 100%
  ])('%i × %i bp = %i', (amount, bp, expected) => {
    expect(applyBasisPoints(amount, bp)).toBe(expected);
  });

  it('rejects fractional or negative inputs instead of guessing', () => {
    expect(() => applyBasisPoints(10.5, 2000)).toThrow(RangeError);
    expect(() => applyBasisPoints(-1, 2000)).toThrow(RangeError);
    expect(() => applyBasisPoints(100, 12.5)).toThrow(RangeError);
  });
});

describe('priceOrder', () => {
  it('prices a simple GB order: VAT on net, no coupon', () => {
    // prd_010 Cable Organiser, £4.99 × 1
    const result = priceOrder({
      lines: [line({ unitPriceMinor: 499 })],
      coupon: null,
      vatRateBp: GB_VAT,
    });
    expect(result).toMatchObject({
      subtotalMinor: 499,
      discountMinor: 0,
      vatMinor: 100,
      totalMinor: 599,
    });
  });

  it('charges VAT on the discounted amount, rounding each step half-up', () => {
    // prd_009 Ceramic Mug, €14.50, SAVE5 (5%), GB delivery (cus_003 pays in EUR)
    const result = priceOrder({
      lines: [line({ unitPriceMinor: 1450 })],
      coupon: coupon({ discountBp: 500 }),
      vatRateBp: GB_VAT,
    });
    // discount 72.5 → 73; taxable 1377; VAT 275.4 → 275; gross 1652
    expect(result.lines[0]).toMatchObject({
      netMinor: 1450,
      discountMinor: 73,
      vatMinor: 275,
      grossMinor: 1652,
    });
    expect(result.totalMinor).toBe(1652);
  });

  it('applies a category coupon only to lines in that category', () => {
    const result = priceOrder({
      lines: [
        line({ productId: 'chair', category: 'furniture', unitPriceMinor: 18999, quantity: 2 }),
        line({ productId: 'phones', category: 'electronics', unitPriceMinor: 12999 }),
        line({ productId: 'mug', category: null, unitPriceMinor: 1250 }),
      ],
      coupon: coupon({ code: 'FURNI20', discountBp: 2000, category: 'furniture' }),
      vatRateBp: GB_VAT,
    });
    const [chair, phones, mug] = result.lines;
    expect(chair!.discountMinor).toBe(7600); // 20% of 37998 = 7599.6 → 7600
    expect(phones!.discountMinor).toBe(0);
    expect(mug!.discountMinor).toBe(0); // null-category products are not "furniture"
    expect(result.discountMinor).toBe(7600);
  });

  it('applies a null-category coupon to every line, including null-category products', () => {
    const result = priceOrder({
      lines: [
        line({ category: 'electronics', unitPriceMinor: 1000 }),
        line({ category: null, unitPriceMinor: 1000 }),
      ],
      coupon: coupon({ discountBp: 1000, category: null }),
      vatRateBp: IE_VAT,
    });
    expect(result.lines.map((l) => l.discountMinor)).toEqual([100, 100]);
  });

  it('rejects a category coupon when no line is in that category', () => {
    const run = () =>
      priceOrder({
        lines: [line({ category: 'electronics' }), line({ category: null })],
        coupon: coupon({ code: 'FURNI20', category: 'furniture' }),
        vatRateBp: GB_VAT,
      });
    expect(run).toThrow(DomainError);
    expect(run).toThrow(expect.objectContaining({ code: 'COUPON_NOT_APPLICABLE' }));
  });

  it('handles a 100% coupon: nothing to pay, no VAT', () => {
    const result = priceOrder({
      lines: [line({ unitPriceMinor: 79900 })],
      coupon: coupon({ discountBp: 10000 }),
      vatRateBp: GB_VAT,
    });
    expect(result).toMatchObject({ discountMinor: 79900, vatMinor: 0, totalMinor: 0 });
  });

  it('uses Irish VAT for IE delivery', () => {
    // prd_005 Wireless Headphones €149.99, TECH15 (15%), IE
    const result = priceOrder({
      lines: [line({ category: 'electronics', unitPriceMinor: 14999 })],
      coupon: coupon({ discountBp: 1500, category: 'electronics' }),
      vatRateBp: IE_VAT,
    });
    // discount 2249.85 → 2250; taxable 12749; VAT 2932.27 → 2932; gross 15681
    expect(result.lines[0]).toMatchObject({
      discountMinor: 2250,
      vatMinor: 2932,
      grossMinor: 15681,
    });
  });

  it('rejects invalid quantities and prices (the API validates too, this is the last guard)', () => {
    const price = (l: PricingLineInput) =>
      priceOrder({ lines: [l], coupon: null, vatRateBp: GB_VAT });
    expect(() => price(line({ quantity: 0 }))).toThrow(RangeError);
    expect(() => price(line({ quantity: 1.5 }))).toThrow(RangeError);
    expect(() => price(line({ unitPriceMinor: 9.99 }))).toThrow(RangeError);
    expect(() => priceOrder({ lines: [], coupon: null, vatRateBp: GB_VAT })).toThrow(RangeError);
  });

  it('keeps its invariants for many random orders', () => {
    // Small seeded generator: reproducible without a property-testing dependency.
    let seed = 42;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % max;
    };
    const categories = [null, 'furniture', 'electronics'] as const;

    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + rand(5) }, (_, j) =>
        line({
          productId: `p${j}`,
          category: categories[rand(3)]!,
          unitPriceMinor: 1 + rand(200_000),
          quantity: 1 + rand(100),
        }),
      );
      const c = rand(2) ? coupon({ discountBp: 1 + rand(10000), category: null }) : null;
      const vatRateBp = rand(2) ? GB_VAT : IE_VAT;
      const r = priceOrder({ lines, coupon: c, vatRateBp });

      for (const l of r.lines) {
        expect(l.netMinor).toBe(l.unitPriceMinor * l.quantity);
        expect(l.discountMinor).toBeGreaterThanOrEqual(0);
        expect(l.discountMinor).toBeLessThanOrEqual(l.netMinor);
        expect(l.grossMinor).toBe(l.netMinor - l.discountMinor + l.vatMinor);
        expect(Number.isInteger(l.vatMinor)).toBe(true);
      }
      expect(r.totalMinor).toBe(r.lines.reduce((a, l) => a + l.grossMinor, 0));
      expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor + r.vatMinor);
    }
  });
});
