import { Controller, Get, Inject, Res } from '@nestjs/common';
import { isDatabaseUp, type PrismaClient } from '@fena/core';
import type { HealthResponse } from '@fena/shared';
import type { Response } from 'express';
import { PRISMA } from '../infra/tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  /** 200 when the database answers, 503 otherwise, so a load balancer can take the instance out. */
  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const up = await isDatabaseUp(this.prisma);
    res.status(up ? 200 : 503);
    return { status: up ? 'ok' : 'degraded', database: up ? 'up' : 'down' };
  }
}
