/**
 * The one ordering used whenever several product or customer rows are locked in a transaction
 * (UTF-16 code-unit order). Every code path sorts with this, so concurrent transactions lock rows in
 * the same sequence and cannot deadlock each other.
 */
export const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
