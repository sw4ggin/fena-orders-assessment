import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@fena/core';
import type { OrderDto, ProductDto, QuoteDto } from '@fena/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, createTestPrisma, newKey, resetDatabase } from './helpers';

// Seed customers (seed/customers.json): alice = GB/GBP, chloe = GB/EUR, brian = IE/EUR.
const ALICE = 'alice@example.com';
const CHLOE = 'chloe@example.com';
const BRIAN = 'brian@example.ie';

let app: INestApplication;
let prisma: PrismaClient;

const http = () => request(app.getHttpServer());
const stockOf = async (id: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const createOrder = (body: object, key = newKey()) =>
  http().post('/api/orders').set('Idempotency-Key', key).send(body);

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

describe('GET /api/products', () => {
  it("shows each product's price and availability in the customer's currency", async () => {
    const res = await http().get('/api/products').query({ email: CHLOE }); // pays in EUR
    expect(res.status).toBe(200);
    const byId = new Map((res.body as ProductDto[]).map((p) => [p.id, p.forCustomer]));

    expect(byId.get('prd_001')).toEqual({
      currency: 'EUR',
      unitPriceMinor: 52000,
      purchasable: true,
    });
    expect(byId.get('prd_007')).toMatchObject({ purchasable: false, reason: 'NOT_PRICED' }); // GBP only
    expect(byId.get('prd_003')).toMatchObject({ purchasable: false, reason: 'OUT_OF_STOCK' });
    expect(byId.get('prd_004')).toMatchObject({ purchasable: true }); // 0 in stock, backorders allowed
  });
});

describe('POST /api/orders/quote', () => {
  it('prices the order on the server and reserves nothing', async () => {
    const res = await http()
      .post('/api/orders/quote')
      .send({
        email: '  Alice@Example.com ', // normalised
        lines: [
          { productId: 'prd_002', quantity: 2 },
          { productId: 'prd_009', quantity: 1 },
        ],
        couponCode: 'furni20', // case-insensitive
      });

    expect(res.status).toBe(200);
    const quote = res.body as QuoteDto;
    // Chair 2 × 18999 = 37998, -20% = 7600 off; mug 1250, no discount (null category).
    // VAT 20%: (37998-7600)=30398 → 6080 (6079.6); 1250 → 250.
    expect(quote).toMatchObject({
      currency: 'GBP',
      deliveryCountry: 'GB',
      vatRateBp: 2000,
      coupon: { code: 'FURNI20', discountBp: 2000, category: 'furniture' },
      subtotalMinor: 39248,
      discountMinor: 7600,
      vatMinor: 6330,
      totalMinor: 37978,
    });
    expect(await stockOf('prd_002')).toBe(12);
  });
});

describe('POST /api/orders', () => {
  const aliceOrder = {
    email: ALICE,
    lines: [
      { productId: 'prd_002', quantity: 2 },
      { productId: 'prd_009', quantity: 1 },
    ],
    couponCode: 'FURNI20',
  };

  it('creates an order with the same totals as the quote, reserves stock and starts the 10-minute window', async () => {
    const quote = (await http().post('/api/orders/quote').send(aliceOrder)).body as QuoteDto;
    const res = await createOrder(aliceOrder);

    expect(res.status).toBe(201);
    const order = res.body as OrderDto;
    expect(order).toMatchObject({
      status: 'pending_payment',
      paymentStatus: 'pending',
      customerEmail: ALICE,
      totalMinor: quote.totalMinor,
      vatMinor: quote.vatMinor,
      discountMinor: quote.discountMinor,
      lines: quote.lines,
    });
    expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(600_000);
    expect(await stockOf('prd_002')).toBe(10);
    expect(await stockOf('prd_009')).toBe(49);
  });

  it('ignores anything the client sends besides product ids, quantities and coupon (e.g. its own prices)', async () => {
    const res = await createOrder({
      email: ALICE,
      lines: [{ productId: 'prd_010', quantity: 1, unitPriceMinor: 1 }],
      totalMinor: 1,
    });
    expect(res.status).toBe(201);
    expect(res.body.totalMinor).toBe(599); // 499 + 100 VAT
  });

  it('keeps the order price when the product price changes later', async () => {
    const { body: order } = await createOrder({
      email: ALICE,
      lines: [{ productId: 'prd_010', quantity: 1 }],
    });
    await prisma.product.update({ where: { id: 'prd_010' }, data: { priceGbpMinor: 999 } });

    const res = await http().get(`/api/orders/${order.id}`);
    expect(res.body.lines[0].unitPriceMinor).toBe(499);
    expect(res.body.totalMinor).toBe(599);
  });

  it('uses the customer currency and delivery-country VAT independently (GB customer paying in EUR)', async () => {
    const res = await createOrder({
      email: CHLOE,
      lines: [{ productId: 'prd_009', quantity: 1 }],
      couponCode: 'SAVE5',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      currency: 'EUR',
      deliveryCountry: 'GB',
      vatRateBp: 2000,
      totalMinor: 1652, // 1450 - 73 + 275
    });
  });

  it('applies Irish VAT for IE delivery', async () => {
    const res = await createOrder({ email: BRIAN, lines: [{ productId: 'prd_010', quantity: 1 }] });
    expect(res.body).toMatchObject({ currency: 'EUR', vatRateBp: 2300, vatMinor: 138 }); // 599 × 23% = 137.77
  });

  describe('rejections (nothing is created or reserved)', () => {
    it.each([
      [
        'unknown email',
        404,
        'CUSTOMER_NOT_FOUND',
        { email: 'nobody@example.com', lines: [{ productId: 'prd_001', quantity: 1 }] },
      ],
      [
        'unknown product',
        404,
        'PRODUCT_NOT_FOUND',
        { email: ALICE, lines: [{ productId: 'nope', quantity: 1 }] },
      ],
      [
        'product not priced in the customer currency',
        422,
        'PRODUCT_NOT_PRICED',
        { email: CHLOE, lines: [{ productId: 'prd_007', quantity: 1 }] },
      ],
      [
        'product with no price at all',
        422,
        'PRODUCT_NOT_PRICED',
        { email: ALICE, lines: [{ productId: 'prd_012', quantity: 1 }] },
      ],
      [
        'expired coupon',
        422,
        'COUPON_EXPIRED',
        { email: ALICE, lines: [{ productId: 'prd_001', quantity: 1 }], couponCode: 'SUMMER15' },
      ],
      [
        "another customer's coupon",
        404,
        'COUPON_NOT_FOUND',
        { email: ALICE, lines: [{ productId: 'prd_001', quantity: 1 }], couponCode: 'FURNI25' },
      ],
      [
        'category coupon with no matching line',
        422,
        'COUPON_NOT_APPLICABLE',
        { email: ALICE, lines: [{ productId: 'prd_005', quantity: 1 }], couponCode: 'FURNI20' },
      ],
      [
        'quantity of zero',
        400,
        'VALIDATION_FAILED',
        { email: ALICE, lines: [{ productId: 'prd_001', quantity: 0 }] },
      ],
      ['no lines', 400, 'VALIDATION_FAILED', { email: ALICE, lines: [] }],
      [
        'over 100 of one product split across lines',
        400,
        'VALIDATION_FAILED',
        {
          email: ALICE,
          lines: [
            { productId: 'prd_004', quantity: 100 }, // backorders allowed: only the limit stops this
            { productId: 'prd_004', quantity: 1 },
          ],
        },
      ],
    ] as const)('%s → %i %s', async (_name, status, code, body) => {
      const res = await createOrder(body);
      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);
      expect(await prisma.order.count()).toBe(0);
      expect(await stockOf('prd_001')).toBe(5);
    });

    it('requires an Idempotency-Key header', async () => {
      const res = await http()
        .post('/api/orders')
        .send({ email: ALICE, lines: [{ productId: 'prd_001', quantity: 1 }] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });
  });

  it('lets a customer reuse a coupon on several orders (coupons are reusable, DECISIONS #10)', async () => {
    const body = {
      email: ALICE,
      lines: [{ productId: 'prd_009', quantity: 1 }],
      couponCode: 'WELCOME10',
    };
    expect((await createOrder(body)).status).toBe(201);
    expect((await createOrder(body)).status).toBe(201);
  });

  it('keeps its own copy of the coupon: later changes to the coupon do not alter the order', async () => {
    const res = await createOrder({
      email: ALICE,
      lines: [{ productId: 'prd_002', quantity: 1 }],
      couponCode: 'FURNI20',
    });
    await prisma.coupon.updateMany({
      where: { code: 'FURNI20' },
      data: { category: null, discountBp: 5000 },
    });

    const order = (await http().get(`/api/orders/${res.body.id}`)).body as OrderDto;
    expect(order.coupon).toEqual({ code: 'FURNI20', discountBp: 2000, category: 'furniture' });
  });

  describe('stock', () => {
    it('rejects an order for an out-of-stock product and rolls back every other line', async () => {
      const res = await createOrder({
        email: ALICE,
        lines: [
          { productId: 'prd_001', quantity: 1 }, // available, would be reserved first
          { productId: 'prd_003', quantity: 1 }, // 0 in stock, no backorders
        ],
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { productIds: ['prd_003'] },
      });
      expect(await stockOf('prd_001')).toBe(5);
    });

    it('rejects asking for more than is in stock', async () => {
      const res = await createOrder({
        email: ALICE,
        lines: [{ productId: 'prd_001', quantity: 6 }],
      });
      expect(res.status).toBe(409);
      expect(await stockOf('prd_001')).toBe(5);
    });

    it('merges duplicate lines before checking stock', async () => {
      const res = await createOrder({
        email: ALICE,
        lines: [
          { productId: 'prd_001', quantity: 3 },
          { productId: 'prd_001', quantity: 3 },
        ],
      });
      expect(res.status).toBe(409); // 6 > 5, even though each line alone fits
    });

    it('sells backorder products below zero (DECISIONS #20)', async () => {
      const res = await createOrder({
        email: ALICE,
        lines: [{ productId: 'prd_004', quantity: 3 }],
      });
      expect(res.status).toBe(201);
      expect(await stockOf('prd_004')).toBe(-3);
    });

    it('sells the last unit exactly once under 10 concurrent orders', async () => {
      const body = { email: ALICE, lines: [{ productId: 'prd_006', quantity: 1 }] }; // 1 in stock
      const results = await Promise.all(Array.from({ length: 10 }, () => createOrder(body)));

      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, ...Array(9).fill(409)]);
      expect(await stockOf('prd_006')).toBe(0);
      expect(await prisma.order.count()).toBe(1);
    });
  });

  describe('idempotency', () => {
    const body = { email: ALICE, lines: [{ productId: 'prd_001', quantity: 1 }] };

    it('returns the original order for a repeated key and reserves stock once', async () => {
      const key = newKey();
      const first = await createOrder(body, key);
      const again = await createOrder(body, key);

      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.id).toBe(first.body.id);
      expect(await stockOf('prd_001')).toBe(4);
    });

    it('treats a reordered or split cart as the same request', async () => {
      const key = newKey();
      const twoLines = {
        email: ALICE,
        lines: [
          { productId: 'prd_009', quantity: 1 },
          { productId: 'prd_001', quantity: 1 },
          { productId: 'prd_009', quantity: 1 },
        ],
      };
      const merged = {
        email: ALICE,
        lines: [
          { productId: 'prd_001', quantity: 1 },
          { productId: 'prd_009', quantity: 2 },
        ],
      };
      const first = await createOrder(twoLines, key);
      const again = await createOrder(merged, key);
      expect(again.status).toBe(200);
      expect(again.body.id).toBe(first.body.id);
    });

    it('rejects the same key with a different request', async () => {
      const key = newKey();
      await createOrder(body, key);
      const res = await createOrder(
        { ...body, lines: [{ productId: 'prd_001', quantity: 2 }] },
        key,
      );
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('creates exactly one order when the same request is sent 5 times at once', async () => {
      const key = newKey();
      const results = await Promise.all(Array.from({ length: 5 }, () => createOrder(body, key)));

      expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await stockOf('prd_001')).toBe(4);
    });
  });
});

describe('GET /api/orders', () => {
  it("lists a customer's orders, newest first", async () => {
    const a = await createOrder({ email: ALICE, lines: [{ productId: 'prd_009', quantity: 1 }] });
    const b = await createOrder({ email: ALICE, lines: [{ productId: 'prd_010', quantity: 3 }] });
    await createOrder({ email: BRIAN, lines: [{ productId: 'prd_009', quantity: 1 }] });

    const res = await http().get('/api/orders').query({ email: ALICE });
    expect(res.status).toBe(200);
    expect(res.body.map((o: { id: string }) => o.id)).toEqual([b.body.id, a.body.id]);
    expect(res.body[0].itemCount).toBe(3);
  });

  it('returns 404 for an unknown or malformed order id', async () => {
    expect((await http().get('/api/orders/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const malformed = await http().get('/api/orders/not-a-uuid');
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.code).toBe('ORDER_NOT_FOUND');
  });
});
