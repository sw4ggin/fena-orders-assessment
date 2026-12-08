import { Category, Country, Currency } from '@fena/shared';
import { z } from 'zod';

// Raw shapes exactly as in assessment §6.1 and §6.2. `.strict()` rejects unknown fields,
// so a change in the provided data is noticed instead of silently ignored.

const SeedCoupon = z
  .object({
    code: z.string().trim().min(1),
    expired: z.boolean(),
    discountPercentage: z.number().gt(0).lte(100),
    category: Category.nullable(),
  })
  .strict();

export const SeedCustomers = z.array(
  z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      email: z.email(),
      deliveryCountry: Country,
      orderCurrency: Currency,
      completedOrdersCount: z.number().int().nonnegative(),
      abandonedOrdersCount: z.number().int().nonnegative(),
      discountCoupons: z.array(SeedCoupon),
    })
    .strict(),
);

const MinorAmount = z.number().int().positive();

export const SeedProducts = z.array(
  z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      shortDescription: z.string(),
      inStock: z.number().int(),
      allowSellingWhenOutOfStock: z.boolean(),
      category: Category.nullable(),
      priceList: z
        .object({ gbpMinor: MinorAmount.optional(), eurMinor: MinorAmount.optional() })
        .strict(),
    })
    .strict(),
);

/** Standard VAT rates by delivery country, in basis points. Sources: docs/DECISIONS.md #5. */
export const STANDARD_VAT_RATES_BP: Record<Country, number> = { GB: 2000, IE: 2300 };

/**
 * 12.5% -> 1250. Rejects more than two decimals rather than rounding, because
 * a silently changed discount is a pricing bug.
 */
export function percentToBasisPoints(percent: number): number {
  const bp = Math.round(percent * 100);
  if (Math.abs(bp - percent * 100) > 1e-6) {
    throw new Error(`Discount percentage ${percent} has more than 2 decimal places`);
  }
  return bp;
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normaliseCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

export function mapCustomers(raw: z.infer<typeof SeedCustomers>) {
  const customers = raw.map((c) => ({
    id: c.id,
    name: c.name,
    email: normaliseEmail(c.email),
    deliveryCountry: c.deliveryCountry,
    orderCurrency: c.orderCurrency,
    completedOrdersCount: c.completedOrdersCount,
    abandonedOrdersCount: c.abandonedOrdersCount,
  }));
  const coupons = raw.flatMap((c) =>
    c.discountCoupons.map((k) => ({
      customerId: c.id,
      code: normaliseCouponCode(k.code),
      expired: k.expired,
      discountBp: percentToBasisPoints(k.discountPercentage),
      category: k.category,
    })),
  );
  return { customers, coupons };
}

export function mapProducts(raw: z.infer<typeof SeedProducts>) {
  return raw.map((p) => ({
    id: p.id,
    name: p.name,
    shortDescription: p.shortDescription,
    inStock: p.inStock,
    allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
    category: p.category,
    priceGbpMinor: p.priceList.gbpMinor ?? null,
    priceEurMinor: p.priceList.eurMinor ?? null,
  }));
}
