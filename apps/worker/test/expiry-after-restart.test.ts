import 'reflect-metadata';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OrderService, type PrismaClient } from '@fena/core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestPrisma, newKey, resetDatabase } from '../../../scripts/test-db';
import { WorkerModule } from '../src/worker.module';

// WORKER_POLL_INTERVAL_MS is 100 ms in this project (vitest.config.ts).
let prisma: PrismaClient;
let worker: INestApplicationContext | undefined;

const startWorker = () => NestFactory.createApplicationContext(WorkerModule, { logger: false });

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

beforeAll(() => {
  prisma = createTestPrisma();
});

afterAll(async () => {
  await worker?.close();
  await prisma?.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

it('an order whose deadline passes while no worker is running is expired by the next worker to start', async () => {
  // 1-second TTL, created through the real service.
  const orders = new OrderService(prisma, { orderTtlSeconds: 1 });
  const { order } = await orders.create(
    {
      email: 'alice@example.com',
      lines: [{ productId: 'prd_005', quantity: 2 }],
      couponCode: undefined,
    },
    newKey(),
  );

  // A worker is running when the order is created, then stops (crash or deploy) before the deadline.
  worker = await startWorker();
  await worker.close();
  worker = undefined;

  // The deadline passes with no worker at all: nothing expires it.
  await new Promise((r) => setTimeout(r, 1500));
  expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
    'pending',
  );

  // A new worker (could be another instance) finds it from the database alone: there are no in-memory timers.
  worker = await startWorker();
  const expired = await waitFor(
    async () =>
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus ===
      'expired',
    3000,
  );

  expect(expired).toBe(true);
  expect((await prisma.product.findUniqueOrThrow({ where: { id: 'prd_005' } })).inStock).toBe(25);
  const alice = await prisma.customer.findUniqueOrThrow({ where: { email: 'alice@example.com' } });
  expect(alice.abandonedOrdersCount).toBe(2);
});
