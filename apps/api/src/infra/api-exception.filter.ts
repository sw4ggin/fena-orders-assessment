import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { DomainError, type DomainErrorCode } from '@fena/core';
import type { ApiErrorBody } from '@fena/shared';
import type { Response } from 'express';
import { ZodError } from 'zod';

/** An HTTP-level error (e.g. a missing header); business errors are DomainError from @fena/core. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** The one place business errors become HTTP statuses. */
const STATUS_BY_CODE: Record<DomainErrorCode, number> = {
  CUSTOMER_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRODUCT_NOT_FOUND: HttpStatus.NOT_FOUND,
  COUPON_NOT_FOUND: HttpStatus.NOT_FOUND,
  ORDER_NOT_FOUND: HttpStatus.NOT_FOUND,
  EMAIL_NOT_FOUND: HttpStatus.NOT_FOUND,
  REFUND_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRODUCT_NOT_PRICED: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_EXPIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_NOT_APPLICABLE: HttpStatus.UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_KEY_REUSED: HttpStatus.UNPROCESSABLE_ENTITY,
  OUT_OF_STOCK: HttpStatus.CONFLICT,
  ORDER_NOT_PAYABLE: HttpStatus.CONFLICT,
  ORDER_NOT_CANCELLABLE: HttpStatus.CONFLICT,
  ORDER_NOT_REFUNDABLE: HttpStatus.CONFLICT,
  EMAIL_NOT_DEAD: HttpStatus.CONFLICT,
  REFUND_NOT_FAILED: HttpStatus.CONFLICT,
  ORDER_EXPIRED: HttpStatus.CONFLICT,
  INVALID_TRANSITION: HttpStatus.CONFLICT,
};

/** Maps every error to the single ApiErrorBody shape. Unknown errors become a 500 without internals. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const [status, body] = this.toBody(exception);
    if (status >= 500) this.logger.error(exception);
    res.status(status).json(body);
  }

  private toBody(e: unknown): [number, ApiErrorBody] {
    if (e instanceof DomainError) {
      return [
        STATUS_BY_CODE[e.code],
        { error: { code: e.code, message: e.message, details: e.details } },
      ];
    }
    if (e instanceof ApiError) {
      return [e.status, { error: { code: e.code, message: e.message, details: e.details } }];
    }
    if (e instanceof ZodError) {
      return [
        HttpStatus.BAD_REQUEST,
        { error: { code: 'VALIDATION_FAILED', message: 'Request is invalid', details: e.issues } },
      ];
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const code = status === 404 ? 'NOT_FOUND' : (HttpStatus[status] ?? 'HTTP_ERROR');
      return [status, { error: { code, message: e.message } }];
    }
    return [
      HttpStatus.INTERNAL_SERVER_ERROR,
      { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } },
    ];
  }
}
