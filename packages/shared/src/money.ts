import type { Currency } from './domain';

const SYMBOL: Record<Currency, string> = { GBP: '£', EUR: '€' };

/** Integer minor units to "£1,234.56" without floating-point arithmetic. Used by emails and the web app. */
export function formatMoney(minor: number, currency: Currency): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100).toLocaleString('en-GB');
  return `${sign}${SYMBOL[currency]}${major}.${String(abs % 100).padStart(2, '0')}`;
}

/** Basis points to a display string, e.g. 1500 → "15%", 1250 → "12.5%". Display only, never for money. */
export const formatPercent = (bp: number): string => `${bp / 100}%`;
