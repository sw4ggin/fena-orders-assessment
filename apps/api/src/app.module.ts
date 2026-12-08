import { Module } from '@nestjs/common';
import { DevController, DevEndpointsGuard } from './dev/dev.controller';
import { HealthController } from './health/health.controller';
import { InfraModule } from './infra/infra.module';
import { OrdersModule } from './orders/orders.module';

@Module({
  imports: [InfraModule, OrdersModule],
  controllers: [HealthController, DevController],
  providers: [DevEndpointsGuard],
})
export class AppModule {}
