import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockFetch, order, paid } from '../test/fixtures';
import { OrderActions } from './OrderPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: RegExp) => screen.queryByRole('button', { name });

describe('OrderActions shows only what the order allows', () => {
  it('unpaid with time left: pay, decline, cancel; no refund', () => {
    render(<OrderActions order={order()} secondsLeft={300} onChanged={() => {}} />);
    expect(button(/pay now/i)).not.toBeNull();
    expect(button(/declined/i)).not.toBeNull();
    expect(button(/cancel order/i)).not.toBeNull();
    expect(button(/refund/i)).toBeNull();
  });

  it('paid: refund only', () => {
    render(<OrderActions order={paid()} secondsLeft={0} onChanged={() => {}} />);
    expect(button(/request refund/i)).not.toBeNull();
    expect(button(/pay now/i)).toBeNull();
    expect(button(/cancel order/i)).toBeNull();
  });

  it.each([
    ['the payment window has closed', order(), 0],
    ['a refund is in progress', paid({ paymentStatus: 'refund_pending' }), 0],
    ['the order was cancelled', order({ status: 'cancelled', paymentStatus: 'cancelled' }), 300],
  ])('nothing when %s', (_name, o, secondsLeft) => {
    const { container } = render(
      <OrderActions order={o} secondsLeft={secondsLeft} onChanged={() => {}} />,
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('paying', () => {
  it('retries with the same idempotency key after a network error, and a new one afterwards', async () => {
    let calls = 0;
    const fetch = vi.fn((_url: string, _init: RequestInit) => {
      calls++;
      return calls === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(json(200, paid()));
    });
    vi.stubGlobal('fetch', fetch);
    const onChanged = vi.fn();
    render(<OrderActions order={order()} secondsLeft={300} onChanged={onChanged} />);

    fireEvent.click(button(/pay now/i)!);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringMatching(/cannot reach the server/i),
    );
    fireEvent.click(button(/pay now/i)!);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    fireEvent.click(button(/pay now/i)!);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));

    const keys = fetch.mock.calls.map(
      ([, init]) => (init.headers as Record<string, string>)['Idempotency-Key'],
    );
    expect(keys[0]).toBe(keys[1]); // same attempt, retried
    expect(keys[2]).not.toBe(keys[1]); // a new attempt after a definite answer
  });

  it('shows the server error, e.g. when the order expired meanwhile', async () => {
    mockFetch(() =>
      json(409, {
        error: { code: 'ORDER_EXPIRED', message: 'The payment window for this order has closed' },
      }),
    );
    render(<OrderActions order={order()} secondsLeft={5} onChanged={() => {}} />);
    fireEvent.click(button(/pay now/i)!);
    expect((await screen.findByRole('alert')).textContent).toMatch(/payment window .* closed/i);
  });
});
