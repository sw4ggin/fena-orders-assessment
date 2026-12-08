import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { OrderService, PaymentService, RefundService } from '@fena/core';
import {
  EmailQuery,
  IdempotencyKey,
  OrderRequest,
  PaymentRequest,
  type OrderDto,
  type OrderSummaryDto,
  type QuoteDto,
} from '@fena/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../infra/api-exception.filter';

const OrderId = z.uuid();

@Controller('orders')
export class OrdersController {
  constructor(
    @Inject(OrderService) private readonly orders: OrderService,
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(RefundService) private readonly refunds: RefundService,
  ) {}

  /** 200, not 201: a quote creates nothing. */
  @Post('quote')
  @HttpCode(200)
  quote(@Body() body: unknown): Promise<QuoteDto> {
    return this.orders.quote(OrderRequest.parse(body));
  }

  /** 201 for a new order; 200 with `Idempotent-Replayed: true` when the key was seen before. */
  @Post()
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderDto> {
    const key = requireKey(rawKey, 'order');
    const { order, replayed } = await this.orders.create(OrderRequest.parse(body), key);
    res.status(replayed ? 200 : 201);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return order;
  }

  /**
   * Simulated payment. 200 with the updated order for both outcomes: a declined payment is a business
   * result (`paymentStatus: "failed"`), not an API error (docs/DECISIONS.md #42).
   */
  @Post(':id/payments')
  @HttpCode(200)
  async pay(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderDto> {
    const orderId = parseOrderId(id);
    const key = requireKey(rawKey, 'payment attempt');
    const { order, replayed } = await this.payments.pay(
      orderId,
      PaymentRequest.parse(body).outcome,
      key,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return order;
  }

  /** Cancels an unpaid order. Idempotent by nature (cancelling twice returns the cancelled order), so no key. */
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string): Promise<OrderDto> {
    return this.orders.cancel(parseOrderId(id));
  }

  /**
   * Requests a full refund of a paid order. 202: the refund completes in the background (order shows
   * `refund_pending`, then `refunded`). Repeating the request returns the existing refund with 200.
   */
  @Post(':id/refund')
  async refund(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderDto> {
    const { order, created } = await this.refunds.request(parseOrderId(id));
    res.status(created ? 202 : 200);
    return order;
  }

  @Get()
  list(@Query() query: unknown): Promise<OrderSummaryDto[]> {
    return this.orders.listByEmail(EmailQuery.parse(query).email);
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<OrderDto> {
    return this.orders.get(parseOrderId(id));
  }
}

/** A malformed id is simply an order that does not exist. */
function parseOrderId(id: string): string {
  if (!OrderId.safeParse(id).success) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
  return id;
}

function requireKey(rawKey: string | undefined, what: string): string {
  const key = IdempotencyKey.safeParse(rawKey);
  if (!key.success) {
    throw new ApiError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      `Send a unique Idempotency-Key header (8–100 characters) with every new ${what}`,
    );
  }
  return key.data;
}
