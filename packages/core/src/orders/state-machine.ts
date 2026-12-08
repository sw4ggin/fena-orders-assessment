import type { OrderStatus, PaymentStatus } from '@prisma/client';
import { DomainError } from '../errors';

/**
 * The order state machine (docs/DECISIONS.md §3). Every status change goes through `transition()`;
 * the database update that applies it is conditional on `allowedFrom(event)`, so a concurrent change
 * that got there first makes the update match no row instead of overwriting it.
 */
export type OrderEvent =
  | 'PAYMENT_FAILED'
  | 'PAYMENT_SUCCEEDED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REFUND_REQUESTED'
  | 'REFUND_SUCCEEDED';

const RULES: Record<OrderEvent, { from: readonly PaymentStatus[]; to: PaymentStatus }> = {
  PAYMENT_FAILED: { from: ['pending', 'failed'], to: 'failed' },
  PAYMENT_SUCCEEDED: { from: ['pending', 'failed'], to: 'paid' },
  EXPIRED: { from: ['pending', 'failed'], to: 'expired' },
  CANCELLED: { from: ['pending', 'failed'], to: 'cancelled' },
  REFUND_REQUESTED: { from: ['paid'], to: 'refund_pending' },
  REFUND_SUCCEEDED: { from: ['refund_pending'], to: 'refunded' },
};

/** In the current scope the order status follows the payment status (also enforced by a DB CHECK). */
const ORDER_STATUS: Record<PaymentStatus, OrderStatus> = {
  pending: 'pending_payment',
  failed: 'pending_payment',
  paid: 'confirmed',
  refund_pending: 'confirmed',
  expired: 'cancelled',
  cancelled: 'cancelled',
  refunded: 'refunded',
};

export interface OrderState {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}

/** Payment statuses from which `event` is allowed. */
export function allowedFrom(event: OrderEvent): readonly PaymentStatus[] {
  return RULES[event].from;
}

export function canApply(current: PaymentStatus, event: OrderEvent): boolean {
  return RULES[event].from.includes(current);
}

/** The state after `event`, or INVALID_TRANSITION. Pure: callers persist the result. */
export function transition(current: PaymentStatus, event: OrderEvent): OrderState {
  if (!canApply(current, event)) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `Cannot apply ${event} to an order whose payment is ${current}`,
      { paymentStatus: current, event },
    );
  }
  const paymentStatus = RULES[event].to;
  return { paymentStatus, status: ORDER_STATUS[paymentStatus] };
}
