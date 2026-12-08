import { createHash } from 'node:crypto';
import type {
  OrderDto,
  OrderSummaryDto,
  ParsedOrderRequest,
  ProductDto,
  QuoteDto,
} from '@fena/shared';
import { Prisma, type Customer, type PrismaClient, type Product } from '@prisma/client';
import { DomainError } from '../errors';
import { closeUnpaidOrders, expireLockedOrders, lockOrder } from './expire-orders';
import { compareIds } from './ids';
import { canApply } from './state-machine';
import { priceOrder, type PricedOrder, type PricingCoupon } from '../pricing/price-order';
import {
  hasStockFor,
  ORDER_INCLUDE,
  priceIn,
  toOrderDto,
  toOrderSummaryDto,
  toProductDto,
  toQuoteDto,
  type OrderRecord,
} from './mappers';

type Db = PrismaClient | Prisma.TransactionClient;
type OrderLines = ParsedOrderRequest['lines'];

export interface OrderServiceOptions {
  /** Unpaid orders expire this long after creation. */
  orderTtlSeconds: number;
}

/** Orders list is capped; pagination is not needed at this scale (docs/DECISIONS.md §7). */
const LIST_LIMIT = 100;

export class OrderService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: OrderServiceOptions,
  ) {}

  async listProducts(email?: string): Promise<ProductDto[]> {
    const customer = email ? await findCustomer(this.prisma, email) : null;
    const products = await this.prisma.product.findMany({ orderBy: { id: 'asc' } });
    return products.map((p) => toProductDto(p, customer?.orderCurrency));
  }

  /** Prices a prospective order. No side effects: nothing is reserved. */
  async quote(req: ParsedOrderRequest): Promise<QuoteDto> {
    const customer = await findCustomer(this.prisma, req.email);
    const { priced, products } = await priceRequest(this.prisma, customer, req);
    // Non-binding check so checkout can warn early; creation re-checks atomically.
    const short = priced.lines.filter((l) => !hasStockFor(products.get(l.productId)!, l.quantity));
    if (short.length > 0) throw outOfStock(short.map((l) => l.productId));
    return toQuoteDto(customer, priced);
  }

  /**
   * Creates an order: re-prices on the server, reserves stock and starts the payment window,
   * all in one transaction. Idempotent per (customer, key): the same key with the same body returns
   * the original order; with a different body it is rejected.
   */
  async create(
    req: ParsedOrderRequest,
    idempotencyKey: string,
  ): Promise<{ order: OrderDto; replayed: boolean }> {
    const customer = await findCustomer(this.prisma, req.email);
    const lines = mergeLines(req.lines);
    const requestHash = hashRequest(req.email, lines, req.couponCode);

    const result = await this.prisma.$transaction(async (tx) => {
      // Serialise requests with the same key: a concurrent duplicate waits here, then sees the order.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`order:${customer.id}:${idempotencyKey}`}, 0))`;
      const existing = await tx.order.findUnique({
        where: { customerId_idempotencyKey: { customerId: customer.id, idempotencyKey } },
        select: { id: true, requestHash: true },
      });
      if (existing) return { ...existing, replayed: true };

      const { priced, products, couponId } = await priceRequest(tx, customer, { ...req, lines });
      await reserveStock(tx, priced, products);

      // The database clock is the single source of time across instances.
      const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
      const order = await tx.order.create({
        data: {
          customerId: customer.id,
          idempotencyKey,
          requestHash,
          currency: customer.orderCurrency,
          deliveryCountry: customer.deliveryCountry,
          vatRateBp: priced.vatRateBp,
          couponId,
          couponCode: priced.coupon?.code ?? null,
          couponCategory: priced.coupon?.category ?? null,
          discountBp: priced.coupon?.discountBp ?? null,
          subtotalMinor: priced.subtotalMinor,
          discountMinor: priced.discountMinor,
          vatMinor: priced.vatMinor,
          totalMinor: priced.totalMinor,
          createdAt: now,
          expiresAt: new Date(now.getTime() + this.options.orderTtlSeconds * 1000),
          lines: {
            create: priced.lines.map((l) => ({
              productId: l.productId,
              productName: l.productName,
              category: l.category,
              unitPriceMinor: l.unitPriceMinor,
              quantity: l.quantity,
              netMinor: l.netMinor,
              discountMinor: l.discountMinor,
              vatMinor: l.vatMinor,
              grossMinor: l.grossMinor,
            })),
          },
        },
        select: { id: true, requestHash: true },
      });
      return { ...order, replayed: false };
    });

    if (result.replayed && result.requestHash !== requestHash) {
      throw new DomainError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different order request',
      );
    }
    return { order: await this.get(result.id), replayed: result.replayed };
  }

  /**
   * The customer cancels an unpaid order (docs/DECISIONS.md #48): same release as expiry (stock back,
   * abandoned +1). Cancelling a cancelled order is a no-op that returns it, so retries are safe without a key.
   */
  async cancel(orderId: string): Promise<OrderDto> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order.paymentStatus === 'cancelled') return 'already-cancelled';
      if (order.paymentStatus === 'expired') return 'expired';
      if (!canApply(order.paymentStatus, 'CANCELLED')) {
        throw new DomainError(
          'ORDER_NOT_CANCELLABLE',
          `This order cannot be cancelled: its payment is ${order.paymentStatus}`,
          { paymentStatus: order.paymentStatus },
        );
      }
      if (order.overdue) {
        // Past the deadline it is an expiry, not a cancellation (same release, different reason).
        await expireLockedOrders(tx, [order]);
        return 'expired';
      }
      await closeUnpaidOrders(tx, [order], 'CANCELLED');
      return 'cancelled';
    });
    // Thrown after the transaction so that an expiry done above is committed, not rolled back.
    if (outcome === 'expired') {
      throw new DomainError('ORDER_EXPIRED', 'This order has already expired');
    }
    return this.get(orderId);
  }

  async get(orderId: string): Promise<OrderDto> {
    return toOrderDto(await this.findOrder(orderId));
  }

  async listByEmail(email: string): Promise<OrderSummaryDto[]> {
    const customer = await findCustomer(this.prisma, email);
    const orders = await this.prisma.order.findMany({
      where: { customerId: customer.id },
      include: ORDER_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: LIST_LIMIT,
    });
    return orders.map(toOrderSummaryDto);
  }

  private async findOrder(orderId: string): Promise<OrderRecord> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_INCLUDE,
    });
    if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
    return order;
  }
}

// ---------- helpers ----------

async function findCustomer(db: Db, email: string): Promise<Customer> {
  const customer = await db.customer.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!customer) {
    throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer is registered with this email');
  }
  return customer;
}

/** Duplicate product lines are merged and sorted, so equal carts hash equally and locks are taken in a fixed order. */
export function mergeLines(lines: OrderLines): OrderLines {
  const byId = new Map<string, number>();
  for (const l of lines) byId.set(l.productId, (byId.get(l.productId) ?? 0) + l.quantity);
  return [...byId]
    .sort(([a], [b]) => compareIds(a, b))
    .map(([productId, quantity]) => ({ productId, quantity }));
}

function hashRequest(email: string, lines: OrderLines, couponCode?: string): string {
  const canonical = JSON.stringify({ email, lines, couponCode: couponCode ?? null });
  return createHash('sha256').update(canonical).digest('hex');
}

async function priceRequest(
  db: Db,
  customer: Customer,
  req: Pick<ParsedOrderRequest, 'lines' | 'couponCode'>,
): Promise<{ priced: PricedOrder; products: Map<string, Product>; couponId: string | null }> {
  const lines = mergeLines(req.lines);
  const ids = lines.map((l) => l.productId);
  const products = new Map(
    (await db.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]),
  );

  const missing = ids.filter((id) => !products.has(id));
  if (missing.length > 0) {
    throw new DomainError('PRODUCT_NOT_FOUND', 'Some products do not exist', {
      productIds: missing,
    });
  }
  const unpriced = ids.filter((id) => priceIn(products.get(id)!, customer.orderCurrency) === null);
  if (unpriced.length > 0) {
    throw new DomainError(
      'PRODUCT_NOT_PRICED',
      `Some products are not sold in ${customer.orderCurrency}`,
      { productIds: unpriced, currency: customer.orderCurrency },
    );
  }

  const vat = await db.vatRate.findUnique({ where: { country: customer.deliveryCountry } });
  if (!vat) throw new Error(`No VAT rate configured for ${customer.deliveryCountry}`); // config bug → 500

  const coupon = req.couponCode ? await findCoupon(db, customer.id, req.couponCode) : null;
  const priced = priceOrder({
    lines: lines.map((l) => {
      const p = products.get(l.productId)!;
      return {
        productId: p.id,
        productName: p.name,
        category: p.category,
        unitPriceMinor: priceIn(p, customer.orderCurrency)!,
        quantity: l.quantity,
      };
    }),
    coupon: coupon && {
      code: coupon.code,
      discountBp: coupon.discountBp,
      category: coupon.category,
    },
    vatRateBp: vat.rateBp,
  });
  return { priced, products, couponId: coupon?.id ?? null };
}

async function findCoupon(
  db: Db,
  customerId: string,
  code: string,
): Promise<PricingCoupon & { id: string }> {
  const coupon = await db.coupon.findUnique({
    where: { customerId_code: { customerId, code: code.trim().toUpperCase() } },
  });
  // Another customer's coupon is reported as "not found", not "not yours".
  if (!coupon) throw new DomainError('COUPON_NOT_FOUND', `Coupon ${code} was not found`);
  if (coupon.expired) throw new DomainError('COUPON_EXPIRED', `Coupon ${code} has expired`);
  return {
    id: coupon.id,
    code: coupon.code,
    discountBp: coupon.discountBp,
    category: coupon.category,
  };
}

/**
 * Atomic conditional decrement per product (docs/DECISIONS.md #19–#20). The condition is evaluated
 * on the row as it is at update time, so concurrent orders for the last unit cannot both succeed.
 * Lines are already sorted by product id, so concurrent orders lock rows in the same order (no deadlocks).
 */
async function reserveStock(
  tx: Prisma.TransactionClient,
  priced: PricedOrder,
  products: Map<string, Product>,
): Promise<void> {
  const short: string[] = [];
  for (const line of priced.lines) {
    const { count } = await tx.product.updateMany({
      where: {
        id: line.productId,
        OR: [{ allowSellingWhenOutOfStock: true }, { inStock: { gte: line.quantity } }],
      },
      data: { inStock: { decrement: line.quantity } },
    });
    if (count === 0) short.push(line.productId);
  }
  // Throwing rolls back every decrement made above.
  if (short.length > 0) throw outOfStock(short, products);
}

function outOfStock(productIds: string[], products?: Map<string, Product>): DomainError {
  const names = products ? productIds.map((id) => products.get(id)?.name ?? id) : productIds;
  return new DomainError('OUT_OF_STOCK', `Not enough stock: ${names.join(', ')}`, { productIds });
}
