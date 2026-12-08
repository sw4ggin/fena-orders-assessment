import type { OrderDto } from '@fena/shared';

/** What the customer may do with an order right now. Mirrors the server's state machine (DECISIONS §3); the server re-checks. */
export function allowedActions(order: OrderDto, secondsLeft: number) {
  const unpaid = order.status === 'pending_payment';
  return {
    pay: unpaid && secondsLeft > 0,
    cancel: unpaid && secondsLeft > 0,
    refund: order.paymentStatus === 'paid',
  };
}

/**
 * Keep polling while something can still change without the customer doing anything (expiry, email, refund).
 * A failed refund waits for an operator, so it does not keep the page polling.
 */
export function needsPolling(order: Omit<OrderDto, 'lines'>): boolean {
  return (
    order.status === 'pending_payment' ||
    (order.paymentStatus === 'refund_pending' && order.refund?.status !== 'failed') ||
    order.confirmationEmail?.status === 'pending'
  );
}

export function secondsUntil(iso: string, nowMs: number): number {
  return Math.max(0, Math.floor((new Date(iso).getTime() - nowMs) / 1000));
}

/** 534 → "8:54". */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const STATUS_TEXT: Record<string, string> = {
  pending_payment: 'Awaiting payment',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
  pending: 'Not paid yet',
  failed: 'Payment declined',
  paid: 'Paid',
  expired: 'Expired',
  refund_pending: 'Refund in progress',
};

export const statusText = (status: string): string => STATUS_TEXT[status] ?? status;
