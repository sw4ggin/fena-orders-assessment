import { createHash } from 'node:crypto';
import type { OrderDto, PaymentOutcome } from '@fena/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { confirmationKey } from '../email/render';
import { DomainError } from '../errors';
import { expireLockedOrders, lockOrder } from './expire-orders';
import { ORDER_INCLUDE, toOrderDto } from './mappers';
import { allowedFrom, canApply, transition } from './state-machine';

type PayResult =
  | { kind: 'done'; order: OrderDto; replayed: boolean }
  | { kind: 'expired' }
  | { kind: 'key-reused' };

/**
 * Simulated payments (docs/DECISIONS.md #23–#27). One transaction per attempt, holding the order's
 * row lock, so a payment and the expiry sweeper can never both win, and two requests with the same
 * Idempotency-Key run one after the other (the second replays the first's response).
 */
export class PaymentService {
  constructor(private readonly prisma: PrismaClient) {}

  async pay(
    orderId: string,
    outcome: PaymentOutcome,
    idempotencyKey: string,
  ): Promise<{ order: OrderDto; replayed: boolean }> {
    const requestHash = createHash('sha256').update(JSON.stringify({ outcome })).digest('hex');

    const result = await this.prisma.$transaction(async (tx): Promise<PayResult> => {
      const order = await lockOrder(tx, orderId);

      // A repeated key gets the original answer, whatever has happened to the order since.
      const previous = await tx.paymentAttempt.findUnique({
        where: { orderId_idempotencyKey: { orderId, idempotencyKey } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) return { kind: 'key-reused' };
        return {
          kind: 'done',
          order: previous.responseBody as unknown as OrderDto,
          replayed: true,
        };
      }

      if (order.paymentStatus === 'expired') return { kind: 'expired' };
      if (!canApply(order.paymentStatus, 'PAYMENT_SUCCEEDED')) {
        throw new DomainError(
          'ORDER_NOT_PAYABLE',
          `This order cannot be paid: it is already ${order.paymentStatus}`,
          {
            paymentStatus: order.paymentStatus,
          },
        );
      }
      if (order.overdue) {
        // The sweeper has not reached it yet; expire it now so the stock comes back immediately.
        await expireLockedOrders(tx, [order]);
        return { kind: 'expired' };
      }

      const event = outcome === 'success' ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED';
      const next = transition(order.paymentStatus, event);
      const { count } = await tx.order.updateMany({
        where: { id: orderId, paymentStatus: { in: [...allowedFrom(event)] } },
        data: { ...next, ...(outcome === 'success' && { paidAt: order.now }) },
      });
      if (count !== 1) throw new Error(`Payment update matched ${count} orders`); // row is locked: a bug
      if (outcome === 'success') {
        await tx.customer.update({
          where: { id: order.customerId },
          data: { completedOrdersCount: { increment: 1 } },
        });
        // Transactional outbox: the email is recorded with the payment or not at all. The unique key
        // means one confirmation per order; the worker sends it, so the email can never block payment.
        await tx.emailOutbox.create({ data: { orderId, messageKey: confirmationKey(orderId) } });
      }

      const dto = toOrderDto(
        await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE }),
      );
      await tx.paymentAttempt.create({
        data: {
          orderId,
          idempotencyKey,
          requestHash,
          outcome,
          responseStatus: 200,
          responseBody: dto as unknown as Prisma.InputJsonObject,
        },
      });
      return { kind: 'done', order: dto, replayed: false };
    });

    // Errors are thrown after the transaction so that an expiry done above is committed, not rolled back.
    if (result.kind === 'expired') {
      throw new DomainError('ORDER_EXPIRED', 'The payment window for this order has closed');
    }
    if (result.kind === 'key-reused') {
      throw new DomainError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different payment request',
      );
    }
    return { order: result.order, replayed: result.replayed };
  }
}
