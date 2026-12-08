import {
  Inject,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  createPrismaClient,
  expireDueOrders,
  FakeEmailProvider,
  FakeRefundProvider,
  processEmailOutbox,
  processRefunds,
  loadConfig,
  type AppConfig,
  type PrismaClient,
} from '@fena/core';
import { PollingLoop } from './polling-loop';

const APP_CONFIG = Symbol('APP_CONFIG');
const PRISMA = Symbol('PRISMA');

@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    {
      provide: PRISMA,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => createPrismaClient(config.DATABASE_URL),
    },
  ],
})
export class WorkerModule implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Worker');
  private loops: PollingLoop[] = [];

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
  ) {}

  onApplicationBootstrap(): void {
    const logger = {
      log: (m: string) => this.logger.log(m),
      error: (m: string, err: unknown) =>
        this.logger.error(m, err instanceof Error ? err.stack : err),
    };
    const interval = this.config.WORKER_POLL_INTERVAL_MS;
    this.emailProvider = new FakeEmailProvider(this.prisma, {
      failureRate: this.config.EMAIL_FAILURE_RATE,
    });
    this.refundProvider = new FakeRefundProvider({
      failureRate: this.config.REFUND_FAILURE_RATE,
    });
    this.loops = [
      new PollingLoop('expiry-sweeper', interval, () => this.sweepExpiredOrders(), logger),
      new PollingLoop('email-outbox', interval, () => this.sendEmails(), logger),
      new PollingLoop('refunds', interval, () => this.completeRefunds(), logger),
    ];
    this.loops.forEach((l) => l.start());
  }

  /** Expires every overdue order, one batch per transaction, until a batch comes back short. */
  private async sweepExpiredOrders(): Promise<void> {
    const batchSize = 100;
    let total = 0;
    let n: number;
    do {
      n = await expireDueOrders(this.prisma, { batchSize });
      total += n;
    } while (n === batchSize);
    if (total > 0) this.logger.log(`Expired ${total} unpaid order(s)`);
  }

  private emailProvider!: FakeEmailProvider;
  private refundProvider!: FakeRefundProvider;

  /** Sends due confirmation emails, batch after batch, until none are due. */
  private async sendEmails(): Promise<void> {
    for (;;) {
      const r = await processEmailOutbox(this.prisma, this.emailProvider, {
        maxAttempts: this.config.EMAIL_MAX_ATTEMPTS,
        retryBaseMs: this.config.EMAIL_RETRY_BASE_MS,
      });
      if (r.sent + r.retried + r.dead === 0) return;
      this.logger.log(`Emails: ${r.sent} sent, ${r.retried} will retry, ${r.dead} dead`);
    }
  }

  private async completeRefunds(): Promise<void> {
    for (;;) {
      const r = await processRefunds(this.prisma, this.refundProvider, {
        maxAttempts: this.config.REFUND_MAX_ATTEMPTS,
        retryBaseMs: this.config.REFUND_RETRY_BASE_MS,
      });
      if (r.succeeded + r.retried + r.failed === 0) return;
      this.logger.log(
        `Refunds: ${r.succeeded} completed, ${r.retried} will retry, ${r.failed} failed`,
      );
    }
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.logger.log(`Shutting down (${signal ?? 'no signal'}), finishing current ticks`);
    await Promise.all(this.loops.map((l) => l.stop()));
    await this.prisma.$disconnect();
  }
}
