import { expect, it } from 'vitest';
import { parseRoute } from './router';

it.each([
  ['', { page: 'catalog' }],
  ['#/', { page: 'catalog' }],
  ['#/checkout', { page: 'checkout' }],
  ['#/orders', { page: 'orders' }],
  ['#/orders/abc-123', { page: 'order', id: 'abc-123' }],
  ['#/dev', { page: 'dev' }],
  ['#/nope', { page: 'not-found' }],
  ['#/orders/%E0', { page: 'not-found' }], // malformed encoding: no crash
])('%s → %o', (hash, route) => {
  expect(parseRoute(hash)).toEqual(route);
});
