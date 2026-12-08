import type {
  ApiErrorBody,
  DevEmailsDto,
  DevRefundDto,
  OrderDto,
  OrderRequest,
  OrderSummaryDto,
  PaymentOutcome,
  ProductDto,
  QuoteDto,
} from '@fena/shared';

/** An error the API answered with ({ error: { code, message, details } }), or a network failure (status 0). */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }

  /** The request may not have reached the server: retrying with the same idempotency key is safe. */
  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

export interface ApiResponse<T> {
  data: T;
  /** The server's clock (HTTP Date header), used to correct the payment countdown for client clock skew. */
  serverDate: Date | null;
}

async function call<T>(
  method: 'GET' | 'POST',
  path: string,
  { body, headers }: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiRequestError(
      0,
      'NETWORK_ERROR',
      'Cannot reach the server. Check your connection and try again.',
    );
  }
  const text = await res.text();
  const json: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const err = (json as ApiErrorBody | undefined)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? `The server answered ${res.status}`,
      err?.details,
    );
  }
  const date = res.headers.get('date');
  return { data: json as T, serverDate: date ? new Date(date) : null };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const data = <T>(p: Promise<ApiResponse<T>>): Promise<T> => p.then((r) => r.data);
const q = (email: string) => `email=${encodeURIComponent(email)}`;

export const api = {
  products: (email: string) => data(call<ProductDto[]>('GET', `/products?${q(email)}`)),
  quote: (req: OrderRequest) => data(call<QuoteDto>('POST', '/orders/quote', { body: req })),
  createOrder: (req: OrderRequest, idempotencyKey: string) =>
    data(
      call<OrderDto>('POST', '/orders', {
        body: req,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    ),
  order: (id: string) => call<OrderDto>('GET', `/orders/${encodeURIComponent(id)}`),
  orders: (email: string) => data(call<OrderSummaryDto[]>('GET', `/orders?${q(email)}`)),
  pay: (id: string, outcome: PaymentOutcome, idempotencyKey: string) =>
    data(
      call<OrderDto>('POST', `/orders/${id}/payments`, {
        body: { outcome },
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    ),
  cancel: (id: string) => data(call<OrderDto>('POST', `/orders/${id}/cancel`)),
  refund: (id: string) => data(call<OrderDto>('POST', `/orders/${id}/refund`)),
  devEmails: () => data(call<DevEmailsDto>('GET', '/dev/emails')),
  retryEmail: (id: string) => data(call<unknown>('POST', `/dev/emails/${id}/retry`)),
  devRefunds: () => data(call<DevRefundDto[]>('GET', '/dev/refunds')),
  retryRefund: (id: string) => data(call<unknown>('POST', `/dev/refunds/${id}/retry`)),
};

/** Turns an API error into a sentence for the customer, using product names where we know them. */
export function describeError(err: unknown, productNames: Map<string, string> = new Map()): string {
  if (!(err instanceof ApiRequestError)) return 'Something went wrong. Please try again.';
  const ids = (err.details as { productIds?: string[] } | undefined)?.productIds ?? [];
  const names = ids.map((id) => productNames.get(id) ?? id).join(', ');
  switch (err.code) {
    case 'OUT_OF_STOCK':
      return `Not enough stock for: ${names}. Lower the quantity or remove it.`;
    case 'PRODUCT_NOT_PRICED':
      return `Not sold in your currency: ${names}. Remove it to continue.`;
    case 'CUSTOMER_NOT_FOUND':
      return 'No customer is registered with this email.';
    case 'VALIDATION_FAILED':
      return 'Some details are invalid. Check the email and quantities.';
    default:
      return err.message;
  }
}

export const newIdempotencyKey = (): string => crypto.randomUUID();
