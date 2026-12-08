import { Controller, Get, Inject, Query } from '@nestjs/common';
import { OrderService } from '@fena/core';
import { EmailQuery, type ProductDto } from '@fena/shared';

@Controller('products')
export class ProductsController {
  constructor(@Inject(OrderService) private readonly orders: OrderService) {}

  /** Without `email`: both price lists. With `email`: also the price and availability for that customer. */
  @Get()
  list(@Query() query: Record<string, unknown>): Promise<ProductDto[]> {
    const email = query.email === undefined ? undefined : EmailQuery.parse(query).email;
    return this.orders.listProducts(email);
  }
}
