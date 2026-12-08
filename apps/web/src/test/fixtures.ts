import type { OrderDto, ProductDto, QuoteDto } from '@fena/shared';
import { vi } from 'vitest';

export function order(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: '7f1c2d3e-0000-4000-8000-000000000001',
    customerEmail: 'alice@example.com',
    status: 'pending_payment',
    paymentStatus: 'pending',
    currency: 'GBP',
    deliveryCountry: 'GB',
    vatRateBp: 2000,
    coupon: null,
    subtotalMinor: 499,
    discountMinor: 0,
    vatMinor: 100,
    totalMinor: 599,
    lines: [
      {
        productId: 'prd_010',
        productName: 'Cable Organiser',
        category: null,
        unitPriceMinor: 499,
        quantity: 1,
        netMinor: 499,
        discountMinor: 0,
        vatMinor: 100,
        grossMinor: 599,
      },
    ],
    createdAt: '2026-12-08T10:00:00.000Z',
    expiresAt: '2026-12-08T10:10:00.000Z',
    paidAt: null,
    confirmationEmail: null,
    refund: null,
    ...overrides,
  };
}

export const paid = (overrides: Partial<OrderDto> = {}): OrderDto =>
  order({
    status: 'confirmed',
    paymentStatus: 'paid',
    paidAt: '2026-12-08T10:02:00.000Z',
    confirmationEmail: {
      status: 'sent',
      attempts: 1,
      lastError: null,
      sentAt: '2026-12-08T10:02:05.000Z',
    },
    ...overrides,
  });

export const product = (overrides: Partial<ProductDto> = {}): ProductDto => ({
  id: 'prd_010',
  name: 'Cable Organiser',
  shortDescription: 'Keeps cables tidy',
  category: null,
  inStock: 200,
  allowSellingWhenOutOfStock: false,
  prices: { GBP: 499, EUR: 599 },
  forCustomer: { currency: 'GBP', unitPriceMinor: 499, purchasable: true },
  ...overrides,
});

export function quote(overrides: Partial<QuoteDto> = {}): QuoteDto {
  const { lines, subtotalMinor, discountMinor, vatMinor, totalMinor } = order();
  return {
    currency: 'GBP',
    deliveryCountry: 'GB',
    vatRateBp: 2000,
    coupon: null,
    lines,
    subtotalMinor,
    discountMinor,
    vatMinor,
    totalMinor,
    ...overrides,
  };
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** Replaces fetch with `handler`; returns the mock so tests can inspect the calls. */
export function mockFetch(handler: Handler) {
  const fn = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) =>
    Promise.resolve(handler(String(input), init)),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const apiError = (status: number, code: string, message: string, details?: unknown) =>
  json(status, { error: { code, message, details } });
