import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  mapCustomers,
  mapProducts,
  percentToBasisPoints,
  SeedCustomers,
  SeedProducts,
} from './map';

const seedDir = path.resolve(__dirname, '../../../../seed');
const read = (f: string): unknown => JSON.parse(readFileSync(path.join(seedDir, f), 'utf8'));

describe('percentToBasisPoints', () => {
  it('converts whole and two-decimal percentages exactly', () => {
    expect(percentToBasisPoints(10)).toBe(1000);
    expect(percentToBasisPoints(12.5)).toBe(1250);
    expect(percentToBasisPoints(33.33)).toBe(3333);
    expect(percentToBasisPoints(100)).toBe(10000);
  });

  it('rejects more than two decimals instead of rounding silently', () => {
    expect(() => percentToBasisPoints(12.345)).toThrow(/2 decimal places/);
  });
});

describe('seed files', () => {
  it('match the §6 structures and map to rows', () => {
    const { customers, coupons } = mapCustomers(SeedCustomers.parse(read('customers.json')));
    const products = mapProducts(SeedProducts.parse(read('products.json')));

    expect(customers).toHaveLength(6);
    expect(products).toHaveLength(12);
    expect(customers.every((c) => c.email === c.email.toLowerCase())).toBe(true);
    // The same code may belong to several customers, but never twice to one customer.
    const keys = coupons.map((k) => `${k.customerId}:${k.code}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps a missing price as null, never 0', () => {
    const products = mapProducts(SeedProducts.parse(read('products.json')));
    const gbpOnly = products.find((p) => p.id === 'prd_007');
    expect(gbpOnly).toMatchObject({ priceGbpMinor: 1999, priceEurMinor: null });
  });

  it('rejects fields that are not in the provided structure', () => {
    const bad = [
      {
        id: 'x',
        name: 'x',
        shortDescription: '',
        inStock: 1,
        allowSellingWhenOutOfStock: false,
        category: null,
        priceList: {},
        colour: 'red',
      },
    ];
    expect(() => SeedProducts.parse(bad)).toThrow();
  });
});
