import { formatMoney, formatPercent as percent, type OrderDto } from '@fena/shared';

export { formatMoney };

export interface EmailMessage {
  /** Idempotency key: the provider sends each key at most once. */
  messageKey: string;
  to: string;
  subject: string;
  body: string;
}

export const confirmationKey = (orderId: string): string => `order-confirmation:${orderId}`;

/** Plain-text confirmation built from the order's own snapshot (lines, discount, VAT, total). */
export function renderConfirmationEmail(order: OrderDto): EmailMessage {
  const m = (minor: number) => formatMoney(minor, order.currency);
  const lines = order.lines.map(
    (l) => `  ${l.quantity} × ${l.productName} @ ${m(l.unitPriceMinor)}  = ${m(l.netMinor)}`,
  );
  const coupon = order.coupon
    ? `Discount (${order.coupon.code}, ${percent(order.coupon.discountBp)}): -${m(order.discountMinor)}`
    : null;
  const body = [
    `Thank you for your order.`,
    ``,
    `Order ${order.id}`,
    ``,
    ...lines,
    ``,
    `Subtotal: ${m(order.subtotalMinor)}`,
    ...(coupon ? [coupon] : []),
    `VAT (${order.deliveryCountry} ${percent(order.vatRateBp)}): ${m(order.vatMinor)}`,
    `Total paid: ${m(order.totalMinor)}`,
  ].join('\n');
  return {
    messageKey: confirmationKey(order.id),
    to: order.customerEmail,
    subject: `Order confirmed: ${order.id.slice(0, 8)} (${m(order.totalMinor)})`,
    body,
  };
}
