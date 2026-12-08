import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { apiError, json, mockFetch, order, product, quote } from '../test/fixtures';
import { CheckoutPage } from './CheckoutPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const cart = [{ productId: 'prd_010', quantity: 1 }];

it('shows the totals calculated by the server', async () => {
  mockFetch((url) =>
    url.startsWith('/api/products') ? json(200, [product()]) : json(200, quote()),
  );
  render(<CheckoutPage email="alice@example.com" cart={cart} setCart={() => {}} />);
  expect((await screen.findByTestId('total')).textContent).toBe('£5.99');
  expect(screen.getByText('VAT (GB 20%)')).toBeDefined();
});

it('shows a coupon error next to the coupon field and blocks the order', async () => {
  const fetch = mockFetch((url, init) => {
    if (url.startsWith('/api/products')) return json(200, [product()]);
    const body = JSON.parse(String(init.body)) as { couponCode?: string };
    return body.couponCode
      ? apiError(422, 'COUPON_EXPIRED', 'Coupon SUMMER15 has expired')
      : json(200, quote());
  });
  render(<CheckoutPage email="alice@example.com" cart={cart} setCart={() => {}} />);
  await screen.findByTestId('total');

  fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'summer15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

  expect((await screen.findByRole('alert')).textContent).toBe('Coupon SUMMER15 has expired');
  expect(screen.getByRole('button', { name: 'Place order' })).toHaveProperty('disabled', true);
  const quoteBody = JSON.parse(String(fetch.mock.calls.at(-1)![1]!.body)) as object;
  expect(quoteBody).toMatchObject({ couponCode: 'summer15' }); // the server normalises it
});

it('places the order with an idempotency key, empties the cart and opens the order', async () => {
  const fetch = mockFetch((url, init) => {
    if (url.startsWith('/api/products')) return json(200, [product()]);
    if (url === '/api/orders' && init.method === 'POST')
      return json(201, order({ id: 'new-order' }));
    return json(200, quote());
  });
  const setCart = vi.fn();
  render(<CheckoutPage email="alice@example.com" cart={cart} setCart={setCart} />);
  await screen.findByTestId('total');

  fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
  await waitFor(() => expect(window.location.hash).toBe('#/orders/new-order'));
  expect(setCart).toHaveBeenCalledWith([]);
  const create = fetch.mock.calls.find(([url]) => url === '/api/orders')!;
  expect((create[1]!.headers as Record<string, string>)['Idempotency-Key']).toMatch(
    /^[0-9a-f-]{36}$/,
  );
});
