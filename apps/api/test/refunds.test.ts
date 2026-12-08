import type { INestApplication } from '@nestjs/common';
import {
  FakeRefundProvider,
  processRefunds,
  type PrismaClient,
  type RefundProvider,
} from '@fena/core';
import type { DevRefundDto, OrderDto } from '@fena/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, createTestPrisma, newKey, resetDatabase } from './helpers';

const ALICE = 'alice@example.com';
const OPTIONS = { maxAttempts: 3, retryBaseMs: 1000 };

let app: INestApplication;
let prisma: PrismaClient;
const http = () => request(app.getHttpServer());

async function createOrder(): Promise<OrderDto> {
  const res = await http()
    .post('/api/orders')
    .set('Idempotency-Key', newKey())
    .send({ email: ALICE, lines: [{ productId: 'prd_005', quantity: 2 }] });
  expect(res.status).toBe(201);
  return res.body as OrderDto;
}
const pay = (orderId: string, outcome: 'success' | 'failure') =>
  http().post(`/api/orders/${orderId}/payments`).set('Idempotency-Key', newKey()).send({ outcome });
const refund = (orderId: string) => http().post(`/api/orders/${orderId}/refund`);

async function createPaidOrder(): Promise<OrderDto> {
  const order = await createOrder();
  expect((await pay(order.id, 'success')).status).toBe(200);
  return order;
}

const ok: RefundProvider = { refund: async () => {} };
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;

beforeAll(async () => {
  app = await createTestApp();
  prisma = createTestPrisma();
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

describe('POST /api/orders/:id/refund', () => {
  it('a paid order: 202, refund_pending, a refund for the full total', async () => {
    const order = await createPaidOrder();
    const res = await refund(order.id);

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'confirmed', paymentStatus: 'refund_pending' });
    expect(res.body.refund).toMatchObject({
      status: 'pending',
      amountMinor: order.totalMinor,
      completedAt: null,
    });
  });

  // Refunds only from `paid`: every other state is rejected and creates nothing.
  it.each([
    ['pending', async (o: OrderDto) => void o],
    ['failed (declined)', async (o: OrderDto) => void (await pay(o.id, 'failure'))],
    ['cancelled', async (o: OrderDto) => void (await http().post(`/api/orders/${o.id}/cancel`))],
    [
      'expired',
      async (o: OrderDto) => {
        await prisma.$executeRaw`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${o.id}::uuid`;
        await pay(o.id, 'success'); // expires it
      },
    ],
  ])('a %s order cannot be refunded', async (_state, arrange) => {
    const order = await createOrder();
    await arrange(order);
    const before = (await http().get(`/api/orders/${order.id}`)).body as OrderDto;

    const res = await refund(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_NOT_REFUNDABLE');
    expect(await prisma.refund.count()).toBe(0);
    expect((await http().get(`/api/orders/${order.id}`)).body.paymentStatus).toBe(
      before.paymentStatus,
    );
  });

  it('asking again returns the existing refund (200) and never creates a second one', async () => {
    const order = await createPaidOrder();
    await refund(order.id);
    const again = await refund(order.id);

    expect(again.status).toBe(200);
    expect(again.body.paymentStatus).toBe('refund_pending');
    expect(await prisma.refund.count()).toBe(1);
  });

  it('5 refund requests at once create exactly one refund', async () => {
    const order = await createPaidOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => refund(order.id)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 202]);
    expect(await prisma.refund.count()).toBe(1);
  });

  it('returns 404 for an unknown order', async () => {
    const res = await refund('00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(404);
  });
});

describe('refund worker', () => {
  it('completes the refund: order refunded; no restock, counters unchanged', async () => {
    const order = await createPaidOrder();
    await refund(order.id);
    const alice = () => prisma.customer.findUniqueOrThrow({ where: { email: ALICE } });
    const countersBefore = await alice();

    expect(await processRefunds(prisma, ok, OPTIONS)).toEqual({
      succeeded: 1,
      retried: 0,
      failed: 0,
    });

    const after = (await http().get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(after).toMatchObject({ status: 'refunded', paymentStatus: 'refunded' });
    expect(after.refund).toMatchObject({ status: 'succeeded', amountMinor: order.totalMinor });
    expect(after.refund!.completedAt).not.toBeNull();
    expect(await stockOf('prd_005')).toBe(23); // #22: a refund is money back, not a return
    const countersAfter = await alice();
    expect(countersAfter.completedOrdersCount).toBe(countersBefore.completedOrdersCount); // #30
    expect(countersAfter.abandonedOrdersCount).toBe(countersBefore.abandonedOrdersCount);

    expect(await processRefunds(prisma, ok, OPTIONS)).toEqual({
      succeeded: 0,
      retried: 0,
      failed: 0,
    });
    const again = await refund(order.id);
    expect(again.status).toBe(200);
    expect(again.body.paymentStatus).toBe('refunded');
  });

  it('a provider failure is retried later; the order stays refund_pending meanwhile', async () => {
    const order = await createPaidOrder();
    await refund(order.id);
    const failing: RefundProvider = {
      refund: async () => {
        throw new Error('provider timeout');
      },
    };

    expect(await processRefunds(prisma, failing, OPTIONS)).toEqual({
      succeeded: 0,
      retried: 1,
      failed: 0,
    });
    expect(await prisma.refund.findFirstOrThrow()).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'provider timeout',
    });
    expect((await http().get(`/api/orders/${order.id}`)).body.paymentStatus).toBe('refund_pending');

    await prisma.$executeRaw`UPDATE refunds SET next_attempt_at = now() - interval '1 second'`;
    expect(await processRefunds(prisma, ok, OPTIONS)).toEqual({
      succeeded: 1,
      retried: 0,
      failed: 0,
    });
    expect((await http().get(`/api/orders/${order.id}`)).body.paymentStatus).toBe('refunded');
  });

  it('several workers at once complete each refund once', async () => {
    const orders = await Promise.all(Array.from({ length: 3 }, () => createPaidOrder()));
    for (const o of orders) await refund(o.id);
    const calls: string[] = [];
    const counting: RefundProvider = { refund: async (r) => void calls.push(r.refundId) };

    const runs = await Promise.all(
      Array.from({ length: 4 }, () => processRefunds(prisma, counting, OPTIONS)),
    );
    expect(runs.reduce((n, r) => n + r.succeeded, 0)).toBe(3);
    expect(new Set(calls).size).toBe(calls.length); // no refund sent to the provider twice
    expect(await prisma.order.count({ where: { paymentStatus: 'refunded' } })).toBe(3);
  });
});

describe('failed refunds', () => {
  const broken = new FakeRefundProvider({ failureRate: 1 });
  const makeDue = () =>
    prisma.$executeRaw`UPDATE refunds SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'`;

  it('after the last attempt the refund is failed and visible; re-drive completes it', async () => {
    const order = await createPaidOrder();
    await refund(order.id);
    for (const expected of [{ retried: 1 }, { retried: 1 }, { failed: 1 }]) {
      await makeDue();
      expect(await processRefunds(prisma, broken, OPTIONS)).toMatchObject(expected);
    }

    // Failed refunds are left alone by the worker; the money is still owed, so the order stays refund_pending.
    await makeDue();
    expect(await processRefunds(prisma, ok, OPTIONS)).toEqual({
      succeeded: 0,
      retried: 0,
      failed: 0,
    });
    const stuck = (await http().get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(stuck).toMatchObject({ status: 'confirmed', paymentStatus: 'refund_pending' });
    expect(stuck.refund).toMatchObject({ status: 'failed', attempts: 3 });
    expect(stuck.refund!.lastError).toContain('Simulated refund provider failure');

    const list = (await http().get('/api/dev/refunds')).body as DevRefundDto[];
    expect(list).toEqual([
      expect.objectContaining({ orderId: order.id, status: 'failed', currency: 'GBP' }),
    ]);

    const retry = await http().post(`/api/dev/refunds/${list[0]!.id}/retry`);
    expect(retry.status).toBe(202);
    expect(await processRefunds(prisma, ok, OPTIONS)).toEqual({
      succeeded: 1,
      retried: 0,
      failed: 0,
    });
    expect((await http().get(`/api/orders/${order.id}`)).body).toMatchObject({
      paymentStatus: 'refunded',
      refund: { status: 'succeeded', attempts: 1 },
    });
  });

  it('only failed refunds can be re-driven', async () => {
    const order = await createPaidOrder();
    await refund(order.id);
    const { id } = await prisma.refund.findFirstOrThrow();

    const pending = await http().post(`/api/dev/refunds/${id}/retry`);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('REFUND_NOT_FAILED');

    for (const bad of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await http().post(`/api/dev/refunds/${bad}/retry`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('REFUND_NOT_FOUND');
    }
  });
});
