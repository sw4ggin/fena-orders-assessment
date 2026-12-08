import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Country } from '@fena/shared';
import { createPrismaClient } from '../db';
import {
  mapCustomers,
  mapProducts,
  SeedCustomers,
  SeedProducts,
  STANDARD_VAT_RATES_BP,
} from './map';

// dist/seed/run.js -> repo root
const SEED_DIR = process.env.SEED_DIR ?? path.resolve(__dirname, '../../../../seed');

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(path.join(SEED_DIR, file), 'utf8'));
}

/**
 * Inserts the seed data. Safe to run repeatedly: existing rows are left untouched
 * (createMany + skipDuplicates), so live stock levels and customer counters are never reset.
 */
export async function seed(
  databaseUrl?: string,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<void> {
  const { customers, coupons } = mapCustomers(SeedCustomers.parse(readJson('customers.json')));
  const products = mapProducts(SeedProducts.parse(readJson('products.json')));

  const prisma = createPrismaClient(databaseUrl);
  try {
    await prisma.$transaction(async (tx) => {
      for (const [country, rateBp] of Object.entries(STANDARD_VAT_RATES_BP)) {
        await tx.vatRate.upsert({
          where: { country: country as Country },
          create: { country: country as Country, rateBp },
          update: { rateBp },
        });
      }
      const c = await tx.customer.createMany({ data: customers, skipDuplicates: true });
      const k = await tx.coupon.createMany({ data: coupons, skipDuplicates: true });
      const p = await tx.product.createMany({ data: products, skipDuplicates: true });
      if (!quiet)
        console.log(
          `Seed: ${c.count}/${customers.length} customers, ${k.count}/${coupons.length} coupons, ` +
            `${p.count}/${products.length} products inserted (others already existed).`,
        );
    });
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  seed().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
