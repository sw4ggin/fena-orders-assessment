import type { PaymentStatus, Prisma, PrismaClient } from '@prisma/client';
import { DomainError } from '../errors';
import { compareIds } from './ids';
import { allowedFrom, transition } from './state-machine';

export interface LockedOrder {
  id: string;
  customerId: string;
  paymentStatus: PaymentStatus;
}

export interface LockedOrderRow extends LockedOrder {
  /** `expires_at <= now()` by the database clock. */
  overdue: boolean;
  now: Date;
}

/**
 * Locks one order row for the rest of the transaction (`FOR UPDATE` waits for a concurrent holder).
 * Used by every request that changes an order, so payment, cancel and expiry take turns on it.
 *
 * The state is read in a second statement, after the lock is granted, with `clock_timestamp()`:
 * - `now()` is the transaction's start time, and
 * - the select list of a `SELECT … FOR UPDATE` is computed before it waits for the lock,
 * so either way a payment that arrived just before the deadline and then waited for the lock would
 * still count as on time.
 */
export async function lockOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<LockedOrderRow> {
  const locked = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
  const [order] = await tx.$queryRaw<[LockedOrderRow]>`
    SELECT id, customer_id AS "customerId", payment_status::text AS "paymentStatus",
           expires_at <= clock_timestamp() AS overdue, clock_timestamp() AS now
    FROM orders WHERE id = ${orderId}::uuid`;
  return order;
}

/**
 * Closes unpaid orders whose rows the caller has already locked: expired by the deadline, or cancelled
 * by the customer. Both release the reserved stock and count the order as abandoned
 * (docs/DECISIONS.md #21, #29, #48), in the caller's transaction.
 *
 * Product and customer rows are updated in id order, the same order order creation uses, so concurrent
 * transactions always lock rows in the same sequence and cannot deadlock each other.
 */
export async function closeUnpaidOrders(
  tx: Prisma.TransactionClient,
  orders: LockedOrder[],
  event: 'EXPIRED' | 'CANCELLED',
): Promise<void> {
  if (orders.length === 0) return;
  const target = transition(orders[0]!.paymentStatus, event);
  orders.forEach((o) => transition(o.paymentStatus, event)); // throws if any cannot be closed
  const ids = orders.map((o) => o.id);

  const { count } = await tx.order.updateMany({
    where: { id: { in: ids }, paymentStatus: { in: [...allowedFrom(event)] } },
    data: target,
  });
  if (count !== ids.length) {
    // Cannot happen while the caller holds the row locks; rolling back is safer than half-closing.
    throw new Error(`Expected to close ${ids.length} orders, closed ${count}`);
  }

  // Release the reserved stock. Backordered products (negative stock) go back up too.
  const reserved = await tx.orderLine.groupBy({
    by: ['productId'],
    where: { orderId: { in: ids } },
    _sum: { quantity: true },
  });
  // Sorted in JS with the same comparison order creation uses, not by the database's collation
  // (which differs between Postgres builds), so both always lock products in the same order.
  reserved.sort((a, b) => compareIds(a.productId, b.productId));
  for (const r of reserved) {
    await tx.product.update({
      where: { id: r.productId },
      data: { inStock: { increment: r._sum.quantity ?? 0 } },
    });
  }

  const abandoned = new Map<string, number>();
  for (const o of orders) abandoned.set(o.customerId, (abandoned.get(o.customerId) ?? 0) + 1);
  for (const [customerId, n] of [...abandoned].sort(([a], [b]) => compareIds(a, b))) {
    await tx.customer.update({
      where: { id: customerId },
      data: { abandonedOrdersCount: { increment: n } },
    });
  }
}

/** Expires orders the caller has locked and found overdue. */
export function expireLockedOrders(
  tx: Prisma.TransactionClient,
  orders: LockedOrder[],
): Promise<void> {
  return closeUnpaidOrders(tx, orders, 'EXPIRED');
}

/**
 * The expiry sweeper's unit of work: claims up to `batchSize` overdue unpaid orders and expires them
 * in one transaction. `SKIP LOCKED` lets several workers sweep at once without taking the same order,
 * and skips an order that a payment or cancel is holding right now (that request decides its fate).
 * `expires_at` and the database clock are the only inputs, so nothing is lost when a worker restarts.
 *
 * @returns the number of orders expired.
 */
export async function expireDueOrders(
  prisma: PrismaClient,
  { batchSize = 100 }: { batchSize?: number } = {},
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, customer_id AS "customerId", payment_status::text AS "paymentStatus"
      FROM orders
      WHERE payment_status IN ('pending', 'failed') AND expires_at <= now()
      ORDER BY expires_at
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED`;
    await expireLockedOrders(tx, due);
    return due.length;
  });
}
