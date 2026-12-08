import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.url(),
  API_PORT: z.coerce.number().int().positive().default(3000),
  /** Unpaid orders expire this long after creation (assessment §7.2: 10 minutes). */
  ORDER_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  /** Fake email provider: probability (0–1) that a send fails, to demo retries and dead letters. */
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  EMAIL_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  EMAIL_RETRY_BASE_MS: z.coerce.number().int().positive().default(2000),
  /** Fake refund provider: probability (0–1) that a refund call fails, to demo retries and the failed state. */
  REFUND_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  REFUND_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  REFUND_RETRY_BASE_MS: z.coerce.number().int().positive().default(2000),
  NODE_ENV: z.string().optional(),
  /** /api/dev/* (outbox, mailbox, re-drive). Defaults to on, except when NODE_ENV=production. */
  ENABLE_DEV_ENDPOINTS: z.enum(['true', 'false']).optional(),
});

export type AppConfig = z.infer<typeof EnvSchema> & { devEndpointsEnabled: boolean };

/** Parses and validates the environment once at startup; fails fast with a readable message. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const { ENABLE_DEV_ENDPOINTS, NODE_ENV } = parsed.data;
  const devEndpointsEnabled =
    ENABLE_DEV_ENDPOINTS === undefined
      ? NODE_ENV !== 'production'
      : ENABLE_DEV_ENDPOINTS === 'true';
  return { ...parsed.data, devEndpointsEnabled };
}
