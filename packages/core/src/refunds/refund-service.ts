import type { Currency, DevRefundDto, OrderDto } from '@fena/shared';
import type { PrismaClient } from '@prisma/client';
import { DomainError } from '../errors';
import { retryDelayMs } from '../jobs/backoff';
import { lockOrder } from '../orders/expire-orders';
import { ORDER_INCLUDE, toOrderDto } from '../orders/mappers';
import { allowedFrom, canApply, transition } from '../orders/state-machine';

export interface RefundProvider {
  /** Throws when the provider rejects the refund. Same refundId twice refunds once. */
  refund(request: { refundId: string; amountMinor: number; currency: string }): Promise<void>;
}

/**
 * Simulated provider. Fails at random with `failureRate` (REFUND_FAILURE_RATE, default 0) to demo retries
 * and the failed state. Real providers would get refundId as their idempotency key.
 */
export class FakeRefundProvider implements RefundProvider {
  constructor(
    private readonly options: { failureRate: number; random?: () => number } = { failureRate: 0 },
  ) {}

  async refund(): Promise<void> {
    if ((this.options.random ?? Math.random)() < this.options.failureRate) {
      throw new Error('Simulated refund provider failure (REFUND_FAILURE_RATE)');
    }
  }
}

/**
 * Full refunds (docs/DECISIONS.md #33, #55–#57). Requesting only records the refund (payment `refund_pending`);
 * the worker completes it with the provider and sets `refunded`.
 */
export class RefundService {
  constructor(private readonly prisma: PrismaClient) {}

  /** @returns created = false when a refund already existed (the request is safe to repeat). */
  async request(orderId: string): Promise<{ order: OrderDto; created: boolean }> {
    const created = await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order.paymentStatus === 'refund_pending' || order.paymentStatus === 'refunded') {
        return false;
      }
      if (!canApply(order.paymentStatus, 'REFUND_REQUESTED')) {
        throw new DomainError(
          'ORDER_NOT_REFUNDABLE',
          `Only paid orders can be refunded; this payment is ${order.paymentStatus}`,
          { paymentStatus: order.paymentStatus },
        );
      }
      const { totalMinor } = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { totalMinor: true },
      });
      await tx.order.update({
        where: { id: orderId },
        data: transition(order.paymentStatus, 'REFUND_REQUESTED'),
      });
      await tx.refund.create({ data: { orderId, amountMinor: totalMinor } });
      return true;
    });
    const order = toOrderDto(
      await this.prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE }),
    );
    return { order, created };
  }
}

export interface RefundRunOptions {
  /** After this many failed attempts the refund is marked `failed` (REFUND_MAX_ATTEMPTS). */
  maxAttempts: number;
  retryBaseMs: number;
  leaseMs?: number;
  batchSize?: number;
}

export interface RefundRunResult {
  succeeded: number;
  retried: number;
  failed: number;
}

interface ClaimedRefund {
  id: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  attempts: number;
}

/**
 * One pass of the refund worker: the same claim → call provider → record pattern as the email outbox.
 * Completing marks the refund succeeded and moves the order to `refunded` in one transaction.
 * A failing refund is retried with backoff up to `maxAttempts`, then marked `failed`: the order stays
 * `refund_pending` (the money is still owed) until an operator re-drives it.
 */
export async function processRefunds(
  prisma: PrismaClient,
  provider: RefundProvider,
  { maxAttempts, retryBaseMs, leaseMs = 60_000, batchSize = 20 }: RefundRunOptions,
): Promise<RefundRunResult> {
  const claimed = await prisma.$queryRaw<ClaimedRefund[]>`
    UPDATE refunds r
    SET attempts = r.attempts + 1, next_attempt_at = now() + ${leaseMs} * interval '1 millisecond'
    FROM (
      SELECT id FROM refunds
      WHERE status = 'pending' AND next_attempt_at <= now()
      ORDER BY next_attempt_at
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    ) due, orders o
    WHERE r.id = due.id AND o.id = r.order_id
    RETURNING r.id, r.order_id AS "orderId", r.amount_minor AS "amountMinor",
              o.currency::text AS currency, r.attempts`;

  const result: RefundRunResult = { succeeded: 0, retried: 0, failed: 0 };
  for (const job of claimed) {
    try {
      await provider.refund({
        refundId: job.id,
        amountMinor: job.amountMinor,
        currency: job.currency,
      });
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (job.attempts >= maxAttempts) {
        // Visible in GET /api/dev/refunds and on the order; an operator re-drives it.
        await prisma.$executeRaw`
          UPDATE refunds SET status = 'failed', last_error = ${message}
          WHERE id = ${job.id}::uuid AND status = 'pending' AND attempts = ${job.attempts}`;
        result.failed++;
      } else {
        const delay = retryDelayMs(job.attempts, retryBaseMs);
        await prisma.$executeRaw`
          UPDATE refunds
          SET last_error = ${message}, next_attempt_at = now() + ${delay} * interval '1 millisecond'
          WHERE id = ${job.id}::uuid AND status = 'pending' AND attempts = ${job.attempts}`;
        result.retried++;
      }
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const done = await tx.$executeRaw`
        UPDATE refunds SET status = 'succeeded', completed_at = now(), last_error = NULL
        WHERE id = ${job.id}::uuid AND status = 'pending'`;
      if (done === 0) return; // another worker completed it after our lease ran out
      const { count } = await tx.order.updateMany({
        where: { id: job.orderId, paymentStatus: { in: [...allowedFrom('REFUND_SUCCEEDED')] } },
        data: transition('refund_pending', 'REFUND_SUCCEEDED'),
      });
      if (count !== 1) throw new Error(`Order ${job.orderId} was not awaiting its refund`);
    });
    result.succeeded++;
  }
  return result;
}

/** Dev/ops view of refunds, newest first. */
export async function listRefunds(prisma: PrismaClient, limit = 100): Promise<DevRefundDto[]> {
  const refunds = await prisma.refund.findMany({
    orderBy: { requestedAt: 'desc' },
    take: limit,
    include: { order: { select: { currency: true } } },
  });
  return refunds.map((r) => ({
    id: r.id,
    orderId: r.orderId,
    currency: r.order.currency as Currency,
    status: r.status,
    amountMinor: r.amountMinor,
    attempts: r.attempts,
    lastError: r.lastError,
    requestedAt: r.requestedAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
    nextAttemptAt: r.nextAttemptAt.toISOString(),
  }));
}

/** Re-drive a failed refund: back to `pending` with a fresh attempt budget, due now. */
export async function redriveRefund(prisma: PrismaClient, id: string): Promise<void> {
  const { count } = await prisma.refund.updateMany({
    where: { id, status: 'failed' },
    data: { status: 'pending', attempts: 0, nextAttemptAt: new Date(0) },
  });
  if (count === 1) return;
  const exists = await prisma.refund.findUnique({ where: { id }, select: { status: true } });
  if (!exists) throw new DomainError('REFUND_NOT_FOUND', 'Refund not found');
  throw new DomainError(
    'REFUND_NOT_FAILED',
    `Only failed refunds can be re-driven; this one is ${exists.status}`,
    { status: exists.status },
  );
}
