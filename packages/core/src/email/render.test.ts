import type { OrderDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { formatMoney, renderConfirmationEmail } from './render';

describe('formatMoney', () => {
  it.each([
    [0, 'GBP', '£0.00'],
    [5, 'GBP', '£0.05'],
    [1652, 'EUR', '€16.52'],
    [123456789, 'GBP', '£1,234,567.89'],
    [-599, 'EUR', '-€5.99'],
  ] as const)('%i %s → %s', (minor, currency, text) => {
    expect(formatMoney(minor, currency)).toBe(text);
  });
});

it('the confirmation shows every line, the discount, VAT and the total, and is keyed by order', () => {
  const order = {
    id: '11111111-2222-4333-8444-555555555555',
    customerEmail: 'chloe@example.com',
    currency: 'EUR',
    deliveryCountry: 'GB',
    vatRateBp: 2000,
    coupon: { code: 'SAVE5', discountBp: 500, category: null },
    subtotalMinor: 1450,
    discountMinor: 73,
    vatMinor: 275,
    totalMinor: 1652,
    lines: [
      {
        productId: 'prd_009',
        productName: 'Ceramic Mug',
        category: null,
        unitPriceMinor: 1450,
        quantity: 1,
        netMinor: 1450,
        discountMinor: 73,
        vatMinor: 275,
        grossMinor: 1652,
      },
    ],
  } as OrderDto;

  const email = renderConfirmationEmail(order);
  expect(email.messageKey).toBe(`order-confirmation:${order.id}`);
  expect(email.to).toBe('chloe@example.com');
  expect(email.body).toContain('1 × Ceramic Mug @ €14.50');
  expect(email.body).toContain('Discount (SAVE5, 5%): -€0.73');
  expect(email.body).toContain('VAT (GB 20%): €2.75');
  expect(email.body).toContain('Total paid: €16.52');
});
