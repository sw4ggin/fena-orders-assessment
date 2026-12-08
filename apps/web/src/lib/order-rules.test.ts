import { describe, expect, it } from 'vitest';
import { order, paid } from '../test/fixtures';
import { allowedActions, formatCountdown, needsPolling, secondsUntil } from './order-rules';

describe('allowedActions', () => {
  it.each([
    ['pending, time left', order(), 60, { pay: true, cancel: true, refund: false }],
    [
      'declined, time left',
      order({ paymentStatus: 'failed' }),
      60,
      { pay: true, cancel: true, refund: false },
    ],
    ['pending, window closed', order(), 0, { pay: false, cancel: false, refund: false }],
    ['paid', paid(), 0, { pay: false, cancel: false, refund: true }],
    [
      'refund in progress',
      paid({ paymentStatus: 'refund_pending' }),
      0,
      { pay: false, cancel: false, refund: false },
    ],
    [
      'expired',
      order({ status: 'cancelled', paymentStatus: 'expired' }),
      0,
      { pay: false, cancel: false, refund: false },
    ],
    [
      'refunded',
      paid({ status: 'refunded', paymentStatus: 'refunded' }),
      0,
      { pay: false, cancel: false, refund: false },
    ],
  ] as const)('%s', (_name, o, secondsLeft, expected) => {
    expect(allowedActions(o, secondsLeft)).toEqual(expected);
  });
});

describe('needsPolling', () => {
  it('polls while something can change on its own, and stops when nothing can', () => {
    expect(needsPolling(order())).toBe(true); // may expire
    expect(
      needsPolling(
        paid({
          confirmationEmail: { status: 'pending', attempts: 0, lastError: null, sentAt: null },
        }),
      ),
    ).toBe(true);
    expect(needsPolling(paid({ paymentStatus: 'refund_pending' }))).toBe(true);
    expect(needsPolling(paid())).toBe(false);
    expect(
      needsPolling(
        paid({
          paymentStatus: 'refund_pending',
          refund: {
            status: 'failed',
            amountMinor: 599,
            attempts: 5,
            lastError: 'x',
            requestedAt: '',
            completedAt: null,
          },
        }),
      ),
    ).toBe(false); // waits for an operator
  });
});

it('counts down in whole seconds and never below zero', () => {
  const now = new Date('2026-12-08T10:00:00.000Z').getTime();
  expect(secondsUntil('2026-12-08T10:08:54.900Z', now)).toBe(534);
  expect(formatCountdown(534)).toBe('8:54');
  expect(formatCountdown(5)).toBe('0:05');
  expect(secondsUntil('2026-12-08T09:59:00.000Z', now)).toBe(0);
});
