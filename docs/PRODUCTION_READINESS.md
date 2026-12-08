# Production readiness

What would have to change before this module takes real orders. Ordered roughly by risk.

## Must have

1. **Authentication and authorisation.** Today a customer is an email (#1). Put the API behind the gateway with customer tokens;
   derive the customer from the token, never from the request body; check that an order belongs to the caller on every
   `/orders/:id` route. Staff-only access for the ops endpoints (`/api/dev/*`), which must stay off in production
   (`NODE_ENV=production` already disables them unless `ENABLE_DEV_ENDPOINTS=true`).
2. **A real payment provider.** Replace the simulated outcome with authorise/capture (e.g. a PaymentIntent created at order
   creation), confirm through signed webhooks, pass our idempotency key through, and handle 3-D Secure. Close the expiry race (#27):
   a payment authorised just as the order expires must be voided or refunded automatically, and the expiry window should be
   checked again when the provider confirms.
3. **A real email provider** with idempotency keys. Exactly-once confirmation email after a worker crash relies on the provider
   deduplicating by our message key (`order-confirmation:<orderId>`); if the real provider does not support idempotency keys, keep a provider-side
   message id on the outbox row and check it before resending (or accept a rare duplicate), and alert on it.
4. **Integration with the real customer and product modules.** Stock and coupons are tables in our database (seeded). In production
   either the Orders module owns stock reservations (and the product module reads them) or it calls a reservation API that is itself
   idempotent; negative stock for backorders (#20) must be agreed with the product team.
5. **Monitoring and alerting**: outbox depth and age, dead emails, failed refunds, sweeper lag (oldest overdue `pending` order),
   payment error rates, p95 latency; structured JSON logs with order id and request id; tracing across API → DB → providers.
6. **Rate limiting and abuse controls** on order creation (one customer can hold the last unit for 10 minutes by repeating orders)
   and on payment attempts.

## Should have

- **Database**: managed Postgres with a replica, point-in-time recovery and tested restores; connection pooling (PgBouncer) sized for
  API + worker instances; `bigint` money columns if order values can exceed ~£21M; archive old outbox/payment-attempt rows.
- **Migrations**: run `prisma migrate deploy` as a release step before new code starts; keep migrations backwards compatible
  (expand/contract) so old and new instances can run side by side.
- **Configuration and secrets** from a secret manager; validate at startup (already done with zod in `loadConfig`).
- **Graceful shutdown**: the worker already finishes in-flight ticks on SIGTERM; set the orchestrator's grace period above the
  60-second lease.
- **Dependency upgrades**: `npm audit` reports advisories in dev tooling (Vitest 3, Prisma 6 CLI); move to the current majors.
- **Real-time updates**: the web app polls every 2–5 s; at scale use SSE or WebSockets fed from the outbox.
- **Load test** order creation on hot products (row-lock contention on a single product row) and the sweeper with a large backlog.
- **Scaling the jobs**: the polling workers are fine to thousands of jobs per minute; beyond that, keep the outbox as the source of
  truth and relay it to a broker (SQS/RabbitMQ/Kafka), so the "recorded in the same transaction" guarantee does not change.

## Business decisions to confirm with the PM

- Single-use vs reusable coupons (#10), refund time limits (#34), restock on refund (#22), whether cancellations count as
  abandoned (#48), and emails for refunds/cancellations (#57).
- Price change between quote and order (#17).
- VAT: standard rates only; reduced/zero-rated goods and VAT on cross-border (GB↔IE) sales need a tax review.
