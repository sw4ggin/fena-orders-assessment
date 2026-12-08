import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { json, mockFetch, order, paid } from '../test/fixtures';
import { OrderPage } from './OrderPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the statuses and a countdown to the payment deadline', async () => {
  const expiresAt = new Date(Date.now() + 125_500).toISOString();
  mockFetch(() => json(200, order({ expiresAt })));
  render(<OrderPage id="7f1c2d3e-0000-4000-8000-000000000001" />);

  expect((await screen.findByTestId('countdown')).textContent).toMatch(/^2:0[45]$/);
  expect(screen.getByText('Awaiting payment')).toBeDefined();
  expect(screen.getByText('Not paid yet')).toBeDefined();
});

it('shows the confirmation email status, including a failing one', async () => {
  mockFetch(() =>
    json(
      200,
      paid({
        confirmationEmail: { status: 'pending', attempts: 2, lastError: 'boom', sentAt: null },
      }),
    ),
  );
  render(<OrderPage id="7f1c2d3e-0000-4000-8000-000000000001" />);
  expect((await screen.findByTestId('email-status')).textContent).toMatch(
    /Retrying \(attempt 2 failed\)/,
  );
  expect(screen.getByRole('button', { name: /request refund/i })).toBeDefined();
});

it('says so when the order does not exist', async () => {
  mockFetch(() => json(404, { error: { code: 'ORDER_NOT_FOUND', message: 'Order not found' } }));
  render(<OrderPage id="nope" />);
  expect((await screen.findByRole('alert')).textContent).toBe('Order not found.');
});
