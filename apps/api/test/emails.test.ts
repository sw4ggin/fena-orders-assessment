import type { INestApplication } from '@nestjs/common';
import {
  FakeEmailProvider,
  processEmailOutbox,
  type EmailProvider,
  type OutboxOptions,
  type PrismaClient,
} from '@fena/core';
import type { DevEmailsDto, OrderDto } from '@fena/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, createTestPrisma, newKey, resetDatabase } from './helpers';

const ALICE = 'alice@example.com';
const OPTIONS: OutboxOptions = { maxAttempts: 3, retryBaseMs: 1000 };

let app: INestApplication;
let prisma: PrismaClient;
const http = () => request(app.getHttpServer());

async function createOrder(): Promise<OrderDto> {
  const res = await http()
    .post('/api/orders')
    .set('Idempotency-Key', newKey())
    .send({ email: ALICE, lines: [{ productId: 'prd_005', quantity: 1 }] });
  expect(res.status).toBe(201);
  return res.body as OrderDto;
}

const pay = (orderId: string, outcome: 'success' | 'failure', key = newKey()) =>
  http().post(`/api/orders/${orderId}/payments`).set('Idempotency-Key', key).send({ outcome });

async function createPaidOrder(): Promise<OrderDto> {
  const order = await createOrder();
  expect((await pay(order.id, 'success')).status).toBe(200);
  return order;
}

/** A provider that fails or succeeds per call, in the order given (true = deliver). */
function scripted(...outcomes: boolean[]): EmailProvider {
  const queue = [...outcomes];
  return new FakeEmailProvider(prisma, {
    failureRate: 0.5,
    random: () => ((queue.shift() ?? true) ? 1 : 0),
  });
}
const reliable = () => new FakeEmailProvider(prisma, { failureRate: 0 });
const broken = () => new FakeEmailProvider(prisma, { failureRate: 1 });

/** Skips the backoff wait: makes every pending email due now. */
const makeDue = () =>
  prisma.$executeRaw`UPDATE email_outbox SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'`;

const outboxOf = (orderId: string) => prisma.emailOutbox.findFirstOrThrow({ where: { orderId } });
const getOrder = async (id: string) => (await http().get(`/api/orders/${id}`)).body as OrderDto;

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

describe('transactional outbox', () => {
  it('a successful payment records exactly one confirmation email, which is not sent yet', async () => {
    const order = await createOrder();
    const key = newKey();
    await pay(order.id, 'success', key);
    await pay(order.id, 'success', key); // replay

    expect(await prisma.emailOutbox.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.sentEmail.count()).toBe(0);
    expect((await getOrder(order.id)).confirmationEmail).toMatchObject({
      status: 'pending',
      attempts: 0,
    });
  });

  it('a declined payment records no email', async () => {
    const order = await createOrder();
    await pay(order.id, 'failure');
    expect(await prisma.emailOutbox.count()).toBe(0);
    expect((await getOrder(order.id)).confirmationEmail).toBeNull();
  });
});

describe('sending', () => {
  it('delivers the confirmation to the customer and marks it sent', async () => {
    const order = await createPaidOrder();
    expect(await processEmailOutbox(prisma, reliable(), OPTIONS)).toEqual({
      sent: 1,
      retried: 0,
      dead: 0,
    });

    const [mail] = await prisma.sentEmail.findMany();
    expect(mail).toMatchObject({ messageKey: `order-confirmation:${order.id}`, to: ALICE });
    expect(mail!.body).toContain(`Total paid: £${(order.totalMinor / 100).toFixed(2)}`);
    expect((await getOrder(order.id)).confirmationEmail).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
    expect(await processEmailOutbox(prisma, reliable(), OPTIONS)).toEqual({
      sent: 0,
      retried: 0,
      dead: 0,
    });
  });

  it('an email failure does not change the order: it stays paid, the email waits for a retry', async () => {
    const order = await createPaidOrder();
    expect((await processEmailOutbox(prisma, broken(), OPTIONS)).retried).toBe(1);

    const after = await getOrder(order.id);
    expect(after).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(after.confirmationEmail).toMatchObject({ status: 'pending', attempts: 1 });
    expect(after.confirmationEmail!.lastError).toContain('Simulated email provider failure');

    // Backoff: not due again straight away.
    expect(await processEmailOutbox(prisma, reliable(), OPTIONS)).toEqual({
      sent: 0,
      retried: 0,
      dead: 0,
    });
  });

  it('retries with backoff and eventually delivers', async () => {
    const order = await createPaidOrder();
    const provider = scripted(false, false, true);

    for (const expected of [{ retried: 1 }, { retried: 1 }, { sent: 1 }]) {
      await makeDue();
      expect(await processEmailOutbox(prisma, provider, OPTIONS)).toMatchObject(expected);
    }
    expect(await outboxOf(order.id)).toMatchObject({
      status: 'sent',
      attempts: 3,
      lastError: null,
    });
    expect(await prisma.sentEmail.count()).toBe(1);
  });

  it('the backoff doubles after each failure', async () => {
    const order = await createPaidOrder();
    const delays: number[] = [];
    for (let i = 0; i < 2; i++) {
      await makeDue();
      await processEmailOutbox(prisma, broken(), { ...OPTIONS, maxAttempts: 5 });
      const [{ ms }] = await prisma.$queryRaw<[{ ms: number }]>`
        SELECT EXTRACT(EPOCH FROM next_attempt_at - now()) * 1000 AS ms
        FROM email_outbox WHERE order_id = ${order.id}::uuid`;
      delays.push(Number(ms));
    }
    expect(delays[0]).toBeGreaterThan(500);
    expect(delays[0]).toBeLessThanOrEqual(1000);
    expect(delays[1]).toBeGreaterThan(1500);
    expect(delays[1]).toBeLessThanOrEqual(2000);
  });

  it('several workers at once send each email once', async () => {
    await Promise.all(Array.from({ length: 3 }, () => createPaidOrder()));
    const runs = await Promise.all(
      Array.from({ length: 4 }, () => processEmailOutbox(prisma, reliable(), OPTIONS)),
    );

    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(3);
    expect(await prisma.sentEmail.count()).toBe(3);
  });

  it('a worker that crashes after the provider accepted the email does not cause a duplicate', async () => {
    const order = await createPaidOrder();
    // Delivers, then dies before recording the result.
    const crashing: EmailProvider = {
      send: async (m) => {
        await reliable().send(m);
        throw new Error('worker crashed after send');
      },
    };
    await processEmailOutbox(prisma, crashing, OPTIONS);
    expect((await outboxOf(order.id)).status).toBe('pending');

    await makeDue();
    await processEmailOutbox(prisma, reliable(), OPTIONS);
    expect((await outboxOf(order.id)).status).toBe('sent');
    expect(await prisma.sentEmail.count()).toBe(1); // the provider recognised the message key
  });
});

describe('dead letters and re-drive', () => {
  it('after the last attempt the email is dead, visible, and can be re-driven to delivery', async () => {
    const order = await createPaidOrder();
    for (let i = 0; i < OPTIONS.maxAttempts; i++) {
      await makeDue();
      await processEmailOutbox(prisma, broken(), OPTIONS);
    }
    const dead = await outboxOf(order.id);
    expect(dead).toMatchObject({ status: 'dead', attempts: 3 });

    // Dead emails are left alone by the sender.
    await makeDue();
    expect((await processEmailOutbox(prisma, reliable(), OPTIONS)).sent).toBe(0);
    expect((await getOrder(order.id)).paymentStatus).toBe('paid');

    const list = (await http().get('/api/dev/emails')).body as DevEmailsDto;
    expect(list.outbox).toEqual([
      expect.objectContaining({ id: dead.id, status: 'dead', attempts: 3 }),
    ]);
    expect(list.outbox[0]!.lastError).toContain('Simulated');

    const retry = await http().post(`/api/dev/emails/${dead.id}/retry`);
    expect(retry.status).toBe(202);
    expect(await processEmailOutbox(prisma, reliable(), OPTIONS)).toMatchObject({ sent: 1 });

    const after = (await http().get('/api/dev/emails')).body as DevEmailsDto;
    expect(after.outbox[0]).toMatchObject({ status: 'sent', attempts: 1 });
    expect(after.mailbox).toHaveLength(1);
  });

  it('only dead emails can be re-driven', async () => {
    const order = await createPaidOrder();
    const email = await outboxOf(order.id);

    const pending = await http().post(`/api/dev/emails/${email.id}/retry`);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('EMAIL_NOT_DEAD');

    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await http().post(`/api/dev/emails/${id}/retry`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('EMAIL_NOT_FOUND');
    }
  });
});
