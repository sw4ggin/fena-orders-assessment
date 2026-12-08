import type { INestApplication } from '@nestjs/common';
import { expireDueOrders, type PrismaClient } from '@fena/core';
import type { OrderDto } from '@fena/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, createTestPrisma, newKey, resetDatabase } from './helpers';

// Seed (seed/customers.json, seed/products.json): alice starts with 3 completed / 1 abandoned orders.
const ALICE = 'alice@example.com';
const HEADPHONES = 'prd_005'; // 25 in stock
const SOFA = 'prd_004'; // 0 in stock, backorders allowed

let app: INestApplication;
let prisma: PrismaClient;

const http = () => request(app.getHttpServer());

async function createOrder(lines = [{ productId: HEADPHONES, quantity: 2 }]): Promise<OrderDto> {
  const res = await http()
    .post('/api/orders')
    .set('Idempotency-Key', newKey())
    .send({ email: ALICE, lines });
  expect(res.status).toBe(201);
  return res.body as OrderDto;
}

const pay = (orderId: string, outcome: 'success' | 'failure', key = newKey()) =>
  http().post(`/api/orders/${orderId}/payments`).set('Idempotency-Key', key).send({ outcome });

const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const counters = async () => {
  const c = await prisma.customer.findUniqueOrThrow({ where: { email: ALICE } });
  return { completed: c.completedOrdersCount, abandoned: c.abandonedOrdersCount };
};
const statusOf = (id: string) =>
  prisma.order.findUniqueOrThrow({
    where: { id },
    select: { status: true, paymentStatus: true, paidAt: true },
  });

/** Moves an order's deadline relative to the database clock (negative = already overdue). */
const expireIn = (orderId: string, ms: number) =>
  prisma.$executeRaw`UPDATE orders SET expires_at = now() + ${ms} * interval '1 millisecond' WHERE id = ${orderId}::uuid`;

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

describe('POST /api/orders/:id/payments', () => {
  it('a successful payment confirms the order and counts it as completed', async () => {
    const order = await createOrder();
    const res = await pay(order.id, 'success');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(res.body.paidAt).not.toBeNull();
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
    expect(await stockOf(HEADPHONES)).toBe(23); // stays reserved, now sold
  });

  it('a declined payment is a result, not an error: the order stays payable and a retry can succeed', async () => {
    const order = await createOrder();

    const declined = await pay(order.id, 'failure');
    expect(declined.status).toBe(200);
    expect(declined.body).toMatchObject({ status: 'pending_payment', paymentStatus: 'failed' });
    expect(declined.body.paidAt).toBeNull();
    expect(await stockOf(HEADPHONES)).toBe(23); // still reserved
    expect(await counters()).toEqual({ completed: 3, abandoned: 1 });

    const retried = await pay(order.id, 'success');
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(2);
  });

  it('cannot pay an order twice', async () => {
    const order = await createOrder();
    await pay(order.id, 'success');

    const again = await pay(order.id, 'success');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ORDER_NOT_PAYABLE');
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
  });

  it.each([
    ['no Idempotency-Key', 400, 'IDEMPOTENCY_KEY_REQUIRED', null, { outcome: 'success' }],
    ['an unknown outcome', 400, 'VALIDATION_FAILED', newKey(), { outcome: 'maybe' }],
  ] as const)('rejects a request with %s', async (_name, status, code, key, body) => {
    const order = await createOrder();
    const req = http().post(`/api/orders/${order.id}/payments`);
    const res = await (key ? req.set('Idempotency-Key', key) : req).send(body);
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect((await statusOf(order.id)).paymentStatus).toBe('pending');
  });

  it.each(['00000000-0000-4000-8000-000000000000', 'not-a-uuid'])(
    'returns 404 for order %s',
    async (id) => {
      const res = await pay(id, 'success');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    },
  );
});

describe('payment idempotency', () => {
  it('repeating a key replays the original response without paying again', async () => {
    const order = await createOrder();
    const key = newKey();
    const first = await pay(order.id, 'success', key);
    const second = await pay(order.id, 'success', key);

    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('a replayed decline stays a decline, even after a later payment succeeded', async () => {
    const order = await createOrder();
    const declineKey = newKey();
    await pay(order.id, 'failure', declineKey);
    await pay(order.id, 'success');

    const replay = await pay(order.id, 'failure', declineKey);
    expect(replay.status).toBe(200);
    expect(replay.body.paymentStatus).toBe('failed'); // the response that key originally got
    expect((await statusOf(order.id)).paymentStatus).toBe('paid');
  });

  it('rejects a key reused with a different outcome', async () => {
    const order = await createOrder();
    const key = newKey();
    await pay(order.id, 'failure', key);

    const res = await pay(order.id, 'success', key);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await statusOf(order.id)).paymentStatus).toBe('failed');
  });

  it('the same key sent 5 times at once pays once and gives every caller the same answer', async () => {
    const order = await createOrder();
    const key = newKey();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => pay(order.id, 'success', key)),
    );

    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(4);
    for (const r of results) expect(r.body).toEqual(results[0]!.body);
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(1);
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
  });

  it('5 different keys at once: exactly one payment goes through', async () => {
    const order = await createOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(order.id, 'success')));

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.body.error?.code === 'ORDER_NOT_PAYABLE')).toHaveLength(4);
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
  });
});

describe('expiry', () => {
  it('paying an overdue order fails with 409 and expires it on the spot, even before the sweeper runs', async () => {
    const order = await createOrder();
    await expireIn(order.id, -1000);

    const res = await pay(order.id, 'success');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
    // Read back through a separate connection: the expiry was committed, not rolled back with the error.
    expect(await statusOf(order.id)).toMatchObject({
      status: 'cancelled',
      paymentStatus: 'expired',
      paidAt: null,
    });
    expect(await stockOf(HEADPHONES)).toBe(25); // released
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });

    // Retrying gives the same answer and changes nothing.
    expect((await pay(order.id, 'success')).body.error.code).toBe('ORDER_EXPIRED');
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
    expect(await expireDueOrders(prisma)).toBe(0);
  });

  // Deterministic counterparts of the race test below: each order of events, one at a time.
  it('expire, then pay: the sweeper expires the order and a later payment gets 409 and changes nothing', async () => {
    const order = await createOrder();
    await expireIn(order.id, -1000);
    expect(await expireDueOrders(prisma)).toBe(1);

    const res = await pay(order.id, 'success');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
    expect(await statusOf(order.id)).toMatchObject({ paymentStatus: 'expired', paidAt: null });
    expect(await stockOf(HEADPHONES)).toBe(25); // released once, not twice
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('pay, then the deadline passes, then sweep: the paid order is left alone', async () => {
    const order = await createOrder();
    expect((await pay(order.id, 'success')).status).toBe(200);
    await expireIn(order.id, -1000);

    expect(await expireDueOrders(prisma)).toBe(0);
    expect(await statusOf(order.id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await stockOf(HEADPHONES)).toBe(23);
    expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
  });

  it('decline, then sweep, then pay: a declined order still expires and cannot be paid afterwards', async () => {
    const order = await createOrder();
    await pay(order.id, 'failure');
    await expireIn(order.id, -1000);

    expect(await expireDueOrders(prisma)).toBe(1);
    expect((await pay(order.id, 'success')).body.error.code).toBe('ORDER_EXPIRED');
    expect(await statusOf(order.id)).toMatchObject({
      status: 'cancelled',
      paymentStatus: 'expired',
    });
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
  });

  it('the sweeper expires overdue unpaid orders (pending or declined) and leaves the rest alone', async () => {
    const pending = await createOrder();
    const declined = await createOrder();
    const backorder = await createOrder([{ productId: SOFA, quantity: 3 }]);
    const fresh = await createOrder();
    const paid = await createOrder();
    await pay(declined.id, 'failure');
    await pay(paid.id, 'success');
    for (const o of [pending, declined, backorder, paid]) await expireIn(o.id, -1000);
    expect(await stockOf(SOFA)).toBe(-3);

    expect(await expireDueOrders(prisma)).toBe(3);

    for (const o of [pending, declined, backorder]) {
      expect((await statusOf(o.id)).paymentStatus).toBe('expired');
    }
    expect((await statusOf(fresh.id)).paymentStatus).toBe('pending');
    expect((await statusOf(paid.id)).paymentStatus).toBe('paid');
    expect(await stockOf(HEADPHONES)).toBe(25 - 2 * 2); // fresh + paid keep theirs
    expect(await stockOf(SOFA)).toBe(0); // backorder released too
    expect(await counters()).toEqual({ completed: 4, abandoned: 4 });

    expect(await expireDueOrders(prisma)).toBe(0); // running again changes nothing
  });

  it('several sweepers running at once expire each order exactly once', async () => {
    const orders = await Promise.all(Array.from({ length: 6 }, () => createOrder()));
    for (const o of orders) await expireIn(o.id, -1000);

    const counts = await Promise.all(
      Array.from({ length: 4 }, () => expireDueOrders(prisma, { batchSize: 2 })),
    );
    let total = counts.reduce((a, n) => a + n, 0);
    while (total < 6) total += await expireDueOrders(prisma, { batchSize: 2 }); // leftovers

    expect(total).toBe(6);
    expect(await stockOf(HEADPHONES)).toBe(25);
    expect(await counters()).toEqual({ completed: 3, abandoned: 1 + 6 });
  });

  it('a payment that starts before the deadline but gets the lock after it is too late', async () => {
    const order = await createOrder();
    await expireIn(order.id, 400);

    // Another request holds the order's row lock across the deadline.
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id}::uuid FOR UPDATE`;
      locked();
      await new Promise((r) => setTimeout(r, 1000));
    });
    await lockTaken;
    const res = await pay(order.id, 'success'); // starts ~0.4 s before the deadline, waits for the lock
    await holder;

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
    expect((await statusOf(order.id)).paymentStatus).toBe('expired');
  });

  it('pay vs expire at the deadline: exactly one wins, and stock and counters agree with it', async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) {
      await resetDatabase(prisma);
      const order = await createOrder();
      const deadlineMs = 25;
      await expireIn(order.id, deadlineMs);
      await new Promise((r) => setTimeout(r, deadlineMs - 10 + (i % 20))); // straddle the deadline

      const [payRes, swept] = await Promise.all([
        pay(order.id, 'success'),
        expireDueOrders(prisma),
      ]);
      seen.add(payRes.status);
      const { paymentStatus } = await statusOf(order.id);

      if (payRes.status === 200) {
        expect(paymentStatus).toBe('paid');
        expect(swept).toBe(0);
        expect(await stockOf(HEADPHONES)).toBe(23);
        expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
      } else {
        expect(payRes.status).toBe(409);
        expect(payRes.body.error.code).toBe('ORDER_EXPIRED');
        expect(paymentStatus).toBe('expired');
        expect(await stockOf(HEADPHONES)).toBe(25);
        expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
      }
    }
    // Not asserted (timing-dependent), but useful when reading the output.
    console.log(`pay-vs-expire outcomes seen: ${[...seen].join(', ')}`);
  });
});

describe('POST /api/orders/:id/cancel', () => {
  const cancel = (orderId: string) => http().post(`/api/orders/${orderId}/cancel`);

  it('cancels a pending order: stock released, counted as abandoned, no longer payable', async () => {
    const order = await createOrder();
    const res = await cancel(order.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', paymentStatus: 'cancelled' });
    expect(await stockOf(HEADPHONES)).toBe(25);
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });

    const payRes = await pay(order.id, 'success');
    expect(payRes.status).toBe(409);
    expect(payRes.body.error.code).toBe('ORDER_NOT_PAYABLE');
    expect(await expireDueOrders(prisma)).toBe(0);
  });

  it('cancels a declined order and releases backordered stock too', async () => {
    const order = await createOrder([{ productId: SOFA, quantity: 3 }]);
    await pay(order.id, 'failure');
    expect(await stockOf(SOFA)).toBe(-3);

    expect((await cancel(order.id)).body.paymentStatus).toBe('cancelled');
    expect(await stockOf(SOFA)).toBe(0);
  });

  it('cancelling twice is a no-op the second time (safe to retry)', async () => {
    const order = await createOrder();
    await cancel(order.id);
    const again = await cancel(order.id);

    expect(again.status).toBe(200);
    expect(again.body.paymentStatus).toBe('cancelled');
    expect(await stockOf(HEADPHONES)).toBe(25); // not released twice
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
  });

  it('cannot cancel a paid order', async () => {
    const order = await createOrder();
    await pay(order.id, 'success');

    const res = await cancel(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
    expect((await statusOf(order.id)).paymentStatus).toBe('paid');
  });

  it('cancelling an overdue order expires it instead, and the expiry persists after the 409', async () => {
    const order = await createOrder();
    await expireIn(order.id, -1000);

    const res = await cancel(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
    expect(await statusOf(order.id)).toMatchObject({
      status: 'cancelled',
      paymentStatus: 'expired',
    });
    expect(await stockOf(HEADPHONES)).toBe(25);
    expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
  });

  it('returns 404 for an unknown order', async () => {
    const res = await cancel('00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  it('cancel vs pay at the same time: exactly one wins, and stock and counters agree with it', async () => {
    for (let i = 0; i < 10; i++) {
      await resetDatabase(prisma);
      const order = await createOrder();
      const [cancelRes, payRes] = await Promise.all([cancel(order.id), pay(order.id, 'success')]);

      expect([cancelRes.status, payRes.status].sort()).toEqual([200, 409]);
      const { paymentStatus } = await statusOf(order.id);
      if (payRes.status === 200) {
        expect(paymentStatus).toBe('paid');
        expect(cancelRes.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
        expect(await stockOf(HEADPHONES)).toBe(23);
        expect(await counters()).toEqual({ completed: 4, abandoned: 1 });
      } else {
        expect(paymentStatus).toBe('cancelled');
        expect(payRes.body.error.code).toBe('ORDER_NOT_PAYABLE');
        expect(await stockOf(HEADPHONES)).toBe(25);
        expect(await counters()).toEqual({ completed: 3, abandoned: 2 });
      }
    }
  });
});
