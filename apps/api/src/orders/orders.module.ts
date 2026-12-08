import { Module } from '@nestjs/common';
import {
  OrderService,
  PaymentService,
  RefundService,
  type AppConfig,
  type PrismaClient,
} from '@fena/core';
import { APP_CONFIG, PRISMA } from '../infra/tokens';
import { OrdersController } from './orders.controller';
import { ProductsController } from './products.controller';

@Module({
  controllers: [ProductsController, OrdersController],
  providers: [
    {
      provide: OrderService,
      inject: [PRISMA, APP_CONFIG],
      useFactory: (prisma: PrismaClient, config: AppConfig) =>
        new OrderService(prisma, { orderTtlSeconds: config.ORDER_TTL_SECONDS }),
    },
    {
      provide: PaymentService,
      inject: [PRISMA],
      useFactory: (prisma: PrismaClient) => new PaymentService(prisma),
    },
    {
      provide: RefundService,
      inject: [PRISMA],
      useFactory: (prisma: PrismaClient) => new RefundService(prisma),
    },
  ],
})
export class OrdersModule {}
