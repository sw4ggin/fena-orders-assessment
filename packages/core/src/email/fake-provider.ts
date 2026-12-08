import type { PrismaClient } from '@prisma/client';
import type { EmailMessage } from './render';

export interface EmailProvider {
  /** Throws when the provider rejects the message. Sending the same messageKey twice sends it once. */
  send(message: EmailMessage): Promise<void>;
}

export interface FakeEmailProviderOptions {
  /** Probability 0–1 that a send fails (EMAIL_FAILURE_RATE). */
  failureRate: number;
  /** Injectable for tests. */
  random?: () => number;
}

/**
 * Local stand-in for an email API. Its mailbox is the `sent_emails` table; like a real provider with
 * idempotency keys, a key it has already accepted is acknowledged again without a second email.
 */
export class FakeEmailProvider implements EmailProvider {
  private readonly random: () => number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: FakeEmailProviderOptions,
  ) {
    this.random = options.random ?? Math.random;
  }

  async send(message: EmailMessage): Promise<void> {
    if (this.random() < this.options.failureRate) {
      throw new Error('Simulated email provider failure (EMAIL_FAILURE_RATE)');
    }
    await this.prisma.sentEmail.createMany({ data: [message], skipDuplicates: true });
  }
}
