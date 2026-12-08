import { z } from 'zod';

/** Values from the existing customer/product structures (assessment §6.1, §6.2). */
export const Country = z.enum(['GB', 'IE']);
export type Country = z.infer<typeof Country>;

export const Currency = z.enum(['GBP', 'EUR']);
export type Currency = z.infer<typeof Currency>;

export const Category = z.enum(['furniture', 'electronics']);
export type Category = z.infer<typeof Category>;

/** See docs/DECISIONS.md §3 for the state machine. */
export const OrderStatus = z.enum(['pending_payment', 'confirmed', 'cancelled', 'refunded']);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const PaymentStatus = z.enum([
  'pending',
  'failed',
  'paid',
  'expired',
  'cancelled',
  'refund_pending',
  'refunded',
]);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

/** The simulated payment result chosen by the caller (docs/DECISIONS.md #23). */
export const PaymentOutcome = z.enum(['success', 'failure']);
export type PaymentOutcome = z.infer<typeof PaymentOutcome>;
