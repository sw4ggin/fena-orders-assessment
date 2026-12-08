import { z } from 'zod';
import {
  PaymentOutcome,
  type Category,
  type Country,
  type Currency,
  type OrderStatus,
  type PaymentStatus,
} from './domain';

// ---------- Requests (validated by the API, reused by the web app) ----------

/** Limits are arbitrary guards against abuse (docs/DECISIONS.md #18). */
export const MAX_QUANTITY_PER_LINE = 100;
export const MAX_LINES_PER_ORDER = 50;

export const OrderLineRequest = z.object({
  productId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_LINE),
});

export const OrderRequest = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  lines: z
    .array(OrderLineRequest)
    .min(1)
    .max(MAX_LINES_PER_ORDER)
    // Duplicate lines are merged later; the limit applies to the merged quantity, not each raw line.
    .superRefine((lines, ctx) => {
      const totals = new Map<string, number>();
      for (const l of lines) totals.set(l.productId, (totals.get(l.productId) ?? 0) + l.quantity);
      for (const [productId, quantity] of totals) {
        if (quantity > MAX_QUANTITY_PER_LINE) {
          ctx.addIssue({
            code: 'custom',
            message: `At most ${MAX_QUANTITY_PER_LINE} of ${productId} per order (got ${quantity})`,
          });
        }
      }
    }),
  couponCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(50)
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type OrderRequest = z.input<typeof OrderRequest>;
export type ParsedOrderRequest = z.output<typeof OrderRequest>;

/** Client-generated, e.g. a UUID. Same key + same body = same order. */
export const IdempotencyKey = z
  .string()
  .trim()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'Only letters, digits and _ . : - are allowed');

export const PaymentRequest = z.object({ outcome: PaymentOutcome });
export type PaymentRequest = z.infer<typeof PaymentRequest>;

export const EmailQuery = z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) });

// ---------- Responses ----------

export interface ProductDto {
  id: string;
  name: string;
  shortDescription: string;
  category: Category | null;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  /** Prices excluding VAT, in minor units; null = not sold in that currency. */
  prices: Record<Currency, number | null>;
  /** Only when the catalogue is requested for a customer (`?email=`). */
  forCustomer?: {
    currency: Currency;
    unitPriceMinor: number | null;
    /** false when not priced in the customer's currency or out of stock without backorders. */
    purchasable: boolean;
    reason?: 'NOT_PRICED' | 'OUT_OF_STOCK';
  };
}

export interface PricedLineDto {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
  netMinor: number;
  discountMinor: number;
  vatMinor: number;
  grossMinor: number;
}

export interface TotalsDto {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBp: number;
  coupon: { code: string; discountBp: number; category: Category | null } | null;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface QuoteDto extends TotalsDto {
  lines: PricedLineDto[];
}

export interface OrderDto extends TotalsDto {
  id: string;
  customerEmail: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  lines: PricedLineDto[];
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  /** The order confirmation email (sent asynchronously after payment); null before payment. */
  confirmationEmail: EmailStatusDto | null;
  /** Present once a refund was requested. */
  refund: RefundDto | null;
}

export type OutboxStatus = 'pending' | 'sent' | 'dead';
export type RefundStatus = 'pending' | 'succeeded' | 'failed';

export interface EmailStatusDto {
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

export interface RefundDto {
  /** failed = ran out of attempts, waiting for an operator to re-drive it; the order stays refund_pending. */
  status: RefundStatus;
  attempts: number;
  lastError: string | null;
  amountMinor: number;
  requestedAt: string;
  completedAt: string | null;
}

/** Dev-only view of the email outbox and the fake provider's mailbox (GET /api/dev/emails). */
export interface DevEmailsDto {
  outbox: (EmailStatusDto & {
    id: string;
    orderId: string;
    messageKey: string;
    nextAttemptAt: string;
    createdAt: string;
  })[];
  mailbox: { messageKey: string; to: string; subject: string; body: string; sentAt: string }[];
}

/** Dev-only view of refunds (GET /api/dev/refunds). */
export interface DevRefundDto extends RefundDto {
  id: string;
  orderId: string;
  currency: Currency;
  nextAttemptAt: string;
}

export type OrderSummaryDto = Omit<OrderDto, 'lines'> & { itemCount: number };
