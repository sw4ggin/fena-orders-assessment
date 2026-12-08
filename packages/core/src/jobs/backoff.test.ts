import { expect, it } from 'vitest';
import { MAX_RETRY_DELAY_MS, retryDelayMs } from './backoff';

it('doubles the delay after each failed attempt and caps it', () => {
  expect([1, 2, 3, 4].map((a) => retryDelayMs(a, 2000))).toEqual([2000, 4000, 8000, 16000]);
  expect(retryDelayMs(30, 2000)).toBe(MAX_RETRY_DELAY_MS);
});
