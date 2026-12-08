/**
 * Business-rule violations with stable codes. The API maps each code to an HTTP status in one place
 * (apps/api/src/infra/api-exception.filter.ts); the worker logs them.
 */
export type DomainErrorCode =
  | 'CUSTOMER_NOT_FOUND'
  | 'PRODUCT_NOT_FOUND'
  | 'PRODUCT_NOT_PRICED'
  | 'COUPON_NOT_FOUND'
  | 'COUPON_EXPIRED'
  | 'COUPON_NOT_APPLICABLE'
  | 'OUT_OF_STOCK'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_PAYABLE'
  | 'ORDER_NOT_CANCELLABLE'
  | 'ORDER_NOT_REFUNDABLE'
  | 'EMAIL_NOT_FOUND'
  | 'EMAIL_NOT_DEAD'
  | 'REFUND_NOT_FOUND'
  | 'REFUND_NOT_FAILED'
  | 'ORDER_EXPIRED'
  | 'INVALID_TRANSITION'
  | 'IDEMPOTENCY_KEY_REUSED';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
