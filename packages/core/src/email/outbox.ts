import type { DevEmailsDto } from '@fena/shared';
import type { PrismaClient } from '@prisma/client';
import { DomainError } from '../errors';
import { retryDelayMs } from '../jobs/backoff';
import { ORDER_INCLUDE, toOrderDto } from '../orders/mappers';
import type { EmailProvider } from './fake-provider';
import { renderConfirmationEmail } from './render';

export interface OutboxOptions {
  /** After this many failed attempts the email is marked `dead` (EMAIL_MAX_ATTEMPTS). */
  maxAttempts: number;
  /** Backoff base (EMAIL_RETRY_BASE_MS). */
  retryBaseMs: number;
  /** How long a claim lasts. If a worker dies mid-send, another may retry after this. */
  leaseMs?: number;
  batchSize?: number;
}

export interface OutboxRunResult {
  sent: number;
  retried: number;
  dead: number;
}

interface Claimed {
  id: string;
  orderId: string;
  attempts: number;
}

/**
 * One pass of the outbox sender (docs/DECISIONS.md #50–#54):
 * 1. Claim due rows in one statement (`SKIP LOCKED`): count the attempt and push `next_attempt_at` out
 *    by the lease, then commit. No transaction stays open while talking to the provider.
 * 2. Send each one with its message key. The provider ignores a key it already accepted, so a resend after
 *    a crash or an expired lease does not produce a second email.
 * 3. Record the result, guarded by `attempts = <claimed attempt>` so a worker whose lease ran out
 *    cannot overwrite the newer claim.
 */
export async function processEmailOutbox(
  prisma: PrismaClient,
  provider: EmailProvider,
  { maxAttempts, retryBaseMs, leaseMs = 60_000, batchSize = 20 }: OutboxOptions,
): Promise<OutboxRunResult> {
  const claimed = await prisma.$queryRaw<Claimed[]>`
    UPDATE email_outbox o
    SET attempts = o.attempts + 1, next_attempt_at = now() + ${leaseMs} * interval '1 millisecond'
    FROM (
      SELECT id FROM email_outbox
      WHERE status = 'pending' AND next_attempt_at <= now()
      ORDER BY next_attempt_at
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    ) due
    WHERE o.id = due.id
    RETURNING o.id, o.order_id AS "orderId", o.attempts`;

  const result: OutboxRunResult = { sent: 0, retried: 0, dead: 0 };
  for (const job of claimed) {
    try {
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: job.orderId },
        include: ORDER_INCLUDE,
      });
      await provider.send(renderConfirmationEmail(toOrderDto(order)));
      await prisma.$executeRaw`
        UPDATE email_outbox SET status = 'sent', sent_at = now(), last_error = NULL
        WHERE id = ${job.id}::uuid AND status = 'pending' AND attempts = ${job.attempts}`;
      result.sent++;
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (job.attempts >= maxAttempts) {
        await prisma.$executeRaw`
          UPDATE email_outbox SET status = 'dead', last_error = ${message}
          WHERE id = ${job.id}::uuid AND status = 'pending' AND attempts = ${job.attempts}`;
        result.dead++;
      } else {
        const delay = retryDelayMs(job.attempts, retryBaseMs);
        await prisma.$executeRaw`
          UPDATE email_outbox
          SET last_error = ${message}, next_attempt_at = now() + ${delay} * interval '1 millisecond'
          WHERE id = ${job.id}::uuid AND status = 'pending' AND attempts = ${job.attempts}`;
        result.retried++;
      }
    }
  }
  return result;
}

/** Dev/ops view: the outbox (with dead letters) and the fake provider's mailbox, newest first. */
export async function listEmails(prisma: PrismaClient, limit = 100): Promise<DevEmailsDto> {
  const [outbox, mailbox] = await Promise.all([
    prisma.emailOutbox.findMany({ orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.sentEmail.findMany({ orderBy: { sentAt: 'desc' }, take: limit }),
  ]);
  return {
    outbox: outbox.map((e) => ({
      id: e.id,
      orderId: e.orderId,
      messageKey: e.messageKey,
      status: e.status,
      attempts: e.attempts,
      lastError: e.lastError,
      nextAttemptAt: e.nextAttemptAt.toISOString(),
      createdAt: e.createdAt.toISOString(),
      sentAt: e.sentAt?.toISOString() ?? null,
    })),
    mailbox: mailbox.map((m) => ({
      messageKey: m.messageKey,
      to: m.to,
      subject: m.subject,
      body: m.body,
      sentAt: m.sentAt.toISOString(),
    })),
  };
}

/**
 * Re-drive a dead email: back to `pending` with a fresh attempt budget, due now. The last error is kept
 * until the next attempt replaces it. Only dead emails can be re-driven (a pending one is already queued).
 */
export async function redriveEmail(prisma: PrismaClient, id: string): Promise<void> {
  const { count } = await prisma.emailOutbox.updateMany({
    where: { id, status: 'dead' },
    data: { status: 'pending', attempts: 0, nextAttemptAt: new Date(0) },
  });
  if (count === 1) return;
  const exists = await prisma.emailOutbox.findUnique({ where: { id }, select: { status: true } });
  if (!exists) throw new DomainError('EMAIL_NOT_FOUND', 'Email not found');
  throw new DomainError(
    'EMAIL_NOT_DEAD',
    `Only dead emails can be re-driven; this one is ${exists.status}`,
    {
      status: exists.status,
    },
  );
}
