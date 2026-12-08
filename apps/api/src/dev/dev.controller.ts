import {
  type CanActivate,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  listEmails,
  listRefunds,
  redriveEmail,
  redriveRefund,
  type AppConfig,
  type PrismaClient,
} from '@fena/core';
import type { DevEmailsDto, DevRefundDto } from '@fena/shared';
import { z } from 'zod';
import { ApiError } from '../infra/api-exception.filter';
import { APP_CONFIG, PRISMA } from '../infra/tokens';

/** /api/dev/* exists only when ENABLE_DEV_ENDPOINTS allows it (default: on, off when NODE_ENV=production). */
@Injectable()
export class DevEndpointsGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(): boolean {
    // 404, not 403: a disabled endpoint should look like one that does not exist.
    if (!this.config.devEndpointsEnabled) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    return true;
  }
}

const Id = z.uuid();

/**
 * Local stand-in for an ops console (docs/DECISIONS.md): the email outbox and refunds with their
 * dead/failed items, the fake provider's mailbox, and re-drive. Unauthenticated: see PRODUCTION_READINESS.
 */
@Controller('dev')
@UseGuards(DevEndpointsGuard)
export class DevController {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  @Get('emails')
  emails(): Promise<DevEmailsDto> {
    return listEmails(this.prisma);
  }

  /** Puts a dead email back in the queue with a fresh attempt budget. */
  @Post('emails/:id/retry')
  @HttpCode(202)
  async retryEmail(@Param('id') id: string): Promise<{ id: string; status: 'pending' }> {
    if (!Id.safeParse(id).success) throw new ApiError(404, 'EMAIL_NOT_FOUND', 'Email not found');
    await redriveEmail(this.prisma, id);
    return { id, status: 'pending' };
  }

  @Get('refunds')
  refunds(): Promise<DevRefundDto[]> {
    return listRefunds(this.prisma);
  }

  /** Puts a failed refund back in the queue with a fresh attempt budget. */
  @Post('refunds/:id/retry')
  @HttpCode(202)
  async retryRefund(@Param('id') id: string): Promise<{ id: string; status: 'pending' }> {
    if (!Id.safeParse(id).success) throw new ApiError(404, 'REFUND_NOT_FOUND', 'Refund not found');
    await redriveRefund(this.prisma, id);
    return { id, status: 'pending' };
  }
}
