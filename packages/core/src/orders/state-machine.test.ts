import type { PaymentStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { canApply, transition, type OrderEvent } from './state-machine';

const STATUSES: PaymentStatus[] = [
  'pending',
  'failed',
  'paid',
  'expired',
  'cancelled',
  'refund_pending',
  'refunded',
];

// The full table from docs/DECISIONS.md §3. Anything not listed must be rejected.
const ALLOWED: [PaymentStatus, OrderEvent, PaymentStatus, string][] = [
  ['pending', 'PAYMENT_FAILED', 'failed', 'pending_payment'],
  ['failed', 'PAYMENT_FAILED', 'failed', 'pending_payment'],
  ['pending', 'PAYMENT_SUCCEEDED', 'paid', 'confirmed'],
  ['failed', 'PAYMENT_SUCCEEDED', 'paid', 'confirmed'],
  ['pending', 'EXPIRED', 'expired', 'cancelled'],
  ['failed', 'EXPIRED', 'expired', 'cancelled'],
  ['pending', 'CANCELLED', 'cancelled', 'cancelled'],
  ['failed', 'CANCELLED', 'cancelled', 'cancelled'],
  ['paid', 'REFUND_REQUESTED', 'refund_pending', 'confirmed'],
  ['refund_pending', 'REFUND_SUCCEEDED', 'refunded', 'refunded'],
];

const EVENTS: OrderEvent[] = [
  'PAYMENT_FAILED',
  'PAYMENT_SUCCEEDED',
  'EXPIRED',
  'CANCELLED',
  'REFUND_REQUESTED',
  'REFUND_SUCCEEDED',
];

describe('order state machine', () => {
  it.each(ALLOWED)('%s + %s → %s / %s', (from, event, paymentStatus, status) => {
    expect(transition(from, event)).toEqual({ paymentStatus, status });
  });

  const forbidden = STATUSES.flatMap((s) => EVENTS.map((e) => [s, e] as const)).filter(
    ([s, e]) => !ALLOWED.some(([from, event]) => from === s && event === e),
  );

  it.each(forbidden)('%s + %s is rejected', (from, event) => {
    expect(canApply(from, event)).toBe(false);
    expect(() => transition(from, event)).toThrow(
      expect.objectContaining({ code: 'INVALID_TRANSITION' }),
    );
  });

  it('has no way out of the terminal states', () => {
    for (const terminal of ['expired', 'cancelled', 'refunded'] as const) {
      expect(EVENTS.filter((e) => canApply(terminal, e))).toEqual([]);
    }
  });
});
