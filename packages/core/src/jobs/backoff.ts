/** Longest wait between two attempts of a background job. */
export const MAX_RETRY_DELAY_MS = 10 * 60 * 1000;

/**
 * Exponential backoff: base × 2^(attempt − 1), capped. `attempt` is the attempt that just failed (1-based).
 * No jitter: the retry time is a database value claimed with SKIP LOCKED, so workers do not stampede.
 */
export function retryDelayMs(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** Math.max(0, attempt - 1), MAX_RETRY_DELAY_MS);
}
