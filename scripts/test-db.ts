import { randomUUID } from 'node:crypto';
import { createPrismaClient, seed, type PrismaClient } from '@fena/core';

/** Shared by the API and worker integration tests. DATABASE_URL points at the test database (vitest.config.ts). */
export function createTestPrisma(): PrismaClient {
  return createPrismaClient(process.env.DATABASE_URL);
}

const TABLES = [
  'sent_emails',
  'email_outbox',
  'refunds',
  'payment_attempts',
  'order_lines',
  'orders',
  'coupons',
  'customers',
  'products',
  'vat_rates',
];

/** Empties every table and loads the seed again, so each test starts from the same data. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`);
  await seed(process.env.DATABASE_URL, { quiet: true });
}

export const newKey = (): string => `test-${randomUUID()}`;
