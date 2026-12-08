import { afterEach, expect, it, vi } from 'vitest';
import { apiError, json, mockFetch } from '../test/fixtures';
import { api, ApiRequestError, describeError } from './api';

afterEach(() => vi.unstubAllGlobals());

it('turns the API error shape into an ApiRequestError', async () => {
  mockFetch(() => apiError(409, 'OUT_OF_STOCK', 'Not enough stock', { productIds: ['prd_006'] }));
  const err = await api.quote({ email: 'a@b.c', lines: [] }).catch((e: unknown) => e);

  expect(err).toBeInstanceOf(ApiRequestError);
  expect(err).toMatchObject({ status: 409, code: 'OUT_OF_STOCK' });
  expect(describeError(err, new Map([['prd_006', '4K Monitor']]))).toBe(
    'Not enough stock for: 4K Monitor. Lower the quantity or remove it.',
  );
});

it('reports a network failure as a retryable error', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  const err = (await api.orders('a@b.c').catch((e: unknown) => e)) as ApiRequestError;
  expect(err.isNetworkError).toBe(true);
  expect(describeError(err)).toMatch(/Cannot reach the server/);
});

it('sends the Idempotency-Key header when paying', async () => {
  const fetch = mockFetch(() => json(200, {}));
  await api.pay('order-1', 'success', 'key-12345678');
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('/api/orders/order-1/payments');
  expect(init).toMatchObject({ method: 'POST', body: '{"outcome":"success"}' });
  expect((init!.headers as Record<string, string>)['Idempotency-Key']).toBe('key-12345678');
});
