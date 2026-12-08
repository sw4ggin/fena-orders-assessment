import type {
  Currency,
  OrderDto,
  OrderSummaryDto,
  PricedLineDto,
  ProductDto,
  QuoteDto,
} from '@fena/shared';
import type { Customer, Prisma, Product } from '@prisma/client';
import type { PricedOrder } from '../pricing/price-order';

export function priceIn(product: Product, currency: Currency): number | null {
  return currency === 'GBP' ? product.priceGbpMinor : product.priceEurMinor;
}

/** Enough stock for `quantity`, or backorders allowed. */
export function hasStockFor(product: Product, quantity: number): boolean {
  return product.allowSellingWhenOutOfStock || product.inStock >= quantity;
}

export function toProductDto(p: Product, currency?: Currency): ProductDto {
  const dto: ProductDto = {
    id: p.id,
    name: p.name,
    shortDescription: p.shortDescription,
    category: p.category,
    inStock: p.inStock,
    allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
    prices: { GBP: p.priceGbpMinor, EUR: p.priceEurMinor },
  };
  if (currency) {
    const unitPriceMinor = priceIn(p, currency);
    const reason =
      unitPriceMinor === null ? 'NOT_PRICED' : !hasStockFor(p, 1) ? 'OUT_OF_STOCK' : undefined;
    dto.forCustomer = { currency, unitPriceMinor, purchasable: !reason, ...(reason && { reason }) };
  }
  return dto;
}

export function toQuoteDto(customer: Customer, priced: PricedOrder): QuoteDto {
  return {
    currency: customer.orderCurrency,
    deliveryCountry: customer.deliveryCountry,
    vatRateBp: priced.vatRateBp,
    coupon: priced.coupon,
    subtotalMinor: priced.subtotalMinor,
    discountMinor: priced.discountMinor,
    vatMinor: priced.vatMinor,
    totalMinor: priced.totalMinor,
    lines: priced.lines.map((l): PricedLineDto => ({
      productId: l.productId,
      productName: l.productName,
      category: l.category,
      unitPriceMinor: l.unitPriceMinor,
      quantity: l.quantity,
      netMinor: l.netMinor,
      discountMinor: l.discountMinor,
      vatMinor: l.vatMinor,
      grossMinor: l.grossMinor,
    })),
  };
}

export const ORDER_INCLUDE = {
  lines: { orderBy: { productId: 'asc' } },
  customer: { select: { email: true } },
  emails: { where: { messageKey: { startsWith: 'order-confirmation:' } } }, // unique per order
  refund: true,
} satisfies Prisma.OrderInclude;

export type OrderRecord = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

export function toOrderDto(o: OrderRecord): OrderDto {
  return {
    ...toSummaryBase(o),
    lines: o.lines.map((l) => ({
      productId: l.productId,
      productName: l.productName,
      category: l.category,
      unitPriceMinor: l.unitPriceMinor,
      quantity: l.quantity,
      netMinor: l.netMinor,
      discountMinor: l.discountMinor,
      vatMinor: l.vatMinor,
      grossMinor: l.grossMinor,
    })),
  };
}

export function toOrderSummaryDto(o: OrderRecord): OrderSummaryDto {
  return { ...toSummaryBase(o), itemCount: o.lines.reduce((n, l) => n + l.quantity, 0) };
}

function toSummaryBase(o: OrderRecord): Omit<OrderDto, 'lines'> {
  return {
    id: o.id,
    customerEmail: o.customer.email,
    status: o.status,
    paymentStatus: o.paymentStatus,
    currency: o.currency,
    deliveryCountry: o.deliveryCountry,
    vatRateBp: o.vatRateBp,
    coupon:
      o.couponCode && o.discountBp !== null
        ? { code: o.couponCode, discountBp: o.discountBp, category: o.couponCategory }
        : null,
    subtotalMinor: o.subtotalMinor,
    discountMinor: o.discountMinor,
    vatMinor: o.vatMinor,
    totalMinor: o.totalMinor,
    createdAt: o.createdAt.toISOString(),
    expiresAt: o.expiresAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    confirmationEmail: o.emails[0]
      ? {
          status: o.emails[0].status,
          attempts: o.emails[0].attempts,
          lastError: o.emails[0].lastError,
          sentAt: o.emails[0].sentAt?.toISOString() ?? null,
        }
      : null,
    refund: o.refund
      ? {
          status: o.refund.status,
          amountMinor: o.refund.amountMinor,
          attempts: o.refund.attempts,
          lastError: o.refund.lastError,
          requestedAt: o.refund.requestedAt.toISOString(),
          completedAt: o.refund.completedAt?.toISOString() ?? null,
        }
      : null,
  };
}
