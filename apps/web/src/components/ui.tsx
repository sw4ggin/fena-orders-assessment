import { formatMoney, type Currency } from '@fena/shared';
import type { ReactNode } from 'react';
import { statusText } from '../lib/order-rules';

export function Money({ minor, currency }: { minor: number; currency: Currency }) {
  return <span className="money">{formatMoney(minor, currency)}</span>;
}

const TONE: Record<string, string> = {
  confirmed: 'ok',
  paid: 'ok',
  sent: 'ok',
  succeeded: 'ok',
  refunded: 'info',
  pending_payment: 'warn',
  pending: 'warn',
  refund_pending: 'warn',
  failed: 'bad',
  dead: 'bad',
  cancelled: 'muted',
  expired: 'muted',
};

export function Badge({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`badge badge-${TONE[status] ?? 'muted'}`}>{label ?? statusText(status)}</span>
  );
}

export function ErrorBanner({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div className="banner banner-error" role="alert">
      {children}
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <div className="banner banner-info">{children}</div>;
}

export const shortId = (id: string): string => id.slice(0, 8);

export const formatDateTime = (iso: string): string =>
  new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
