# Decisions, assumptions and limitations

> Source of truth: `docs/assessment.pdf` (§ refs point to it). Numbers `#n` are stable: code comments refer to them.
> Items marked **(user)** were decided by the user; **(auto)** were decided by the AI during unattended work (Phases 5–6)
> and are listed in `docs/REVIEW_NOTES.md` for review. Everything else was proposed by the AI and accepted at a phase review.

## 1. Key decisions

1. **Postgres is the only infrastructure** (user). Expiry, emails and refunds are rows in Postgres tables processed by polling
   workers with `FOR UPDATE SKIP LOCKED`; no Redis/BullMQ. Everything that must happen "together with" a payment is written in the
   payment's own transaction, so there is no dual write to keep consistent (§6 compares the options).
2. **Money is integers.** Minor units everywhere, percentages as basis points, one pure `priceOrder()` shared by quote and order
   creation, half-up rounding per line, VAT on the discounted net. The server always re-prices; client totals are ignored, and the
   order keeps a copy of every price, name and rate (#14–#18).
3. **Stock is reserved when the order is created**, by an atomic conditional decrement, and given back on expiry or cancel.
   Backorder products go negative (user). A refund does not restock (#19–#22).
4. **Every write is safe to retry.** Order creation: `Idempotency-Key` per customer + advisory lock + request hash (#36–#37).
   Payment: key per order, original response replayed (#25, #43). Cancel and refund are idempotent by nature (#48, #55).
5. **One state machine, enforced three times**: a pure `transition()` table, a row lock (`SELECT … FOR UPDATE`) plus conditional
   updates in every service, and database CHECKs on the status pairs (§3, #46–#47).
6. **The deadline is data, not a timer.** `expires_at` comes from the database clock; payment checks it itself; a 5-second sweeper
   cancels overdue orders. Nothing lives in worker memory, so restarts and extra instances are safe (#26–#27, #40, #44–#46).
7. **Exactly one confirmation email = transactional outbox + at-least-once sending + a provider that dedupes by key**, with
   leases, exponential backoff, a visible `dead` state and re-drive (#50–#54).
8. **Refunds run through the same machinery**: requested synchronously (`202`, `refund_pending`), completed by the worker, with a
   retry limit, a visible `failed` state and re-drive (user) (#55–#56).
9. **Business-rule gaps filled conservatively**: coupons are reusable (user), category coupons that match nothing are rejected,
   a declined payment is a normal `200` result (user), customers can cancel unpaid orders and that counts as abandoned (user),
   refunds don't change the counters (user) (#10–#11, #29–#30, #42, #48).
10. **Small and explicit over clever**: customer = email with no auth (out of scope), seed data written by us to cover the edge
    cases (§4), a hand-written hash router and fetch hooks in the web app, dev endpoints behind a flag (#1, #54, #58).

## 2. All assumptions

| #   | Area     | Decision                                                                                                                                                                                                                                                                  | Rejected alternative (why)                                                       |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | Customer | Customer = email (trimmed, lower-cased), no auth (§6 out of scope). Unknown email → `404 CUSTOMER_NOT_FOUND`.                                                                                                                                                             | Guest customers (§7.1 forbids creating them)                                     |
| 2   | Customer | Orders list filtered by email; order IDs are random UUIDs.                                                                                                                                                                                                                | — (auth is a production item)                                                    |
| 3   | Money    | Currency = customer `orderCurrency`; VAT country = `deliveryCountry`; independent, not chosen at checkout.                                                                                                                                                                | Customer picks currency (customer management, out of scope)                      |
| 4   | Money    | No price in the customer's currency → unavailable in the catalogue, `422 PRODUCT_NOT_PRICED` on order.                                                                                                                                                                    | FX conversion (no rate source; a rule nobody asked for)                          |
| 5   | Money    | VAT = standard rate of the delivery country: GB 20%, IE 23% (checked 2026-12-07), in a `vat_rates` table, copied onto the order.                                                                                                                                          | Constants in code (a rate change would need a deploy)                            |
| 6   | Money    | Prices exclude VAT (§6.2); VAT is charged on the discounted net.                                                                                                                                                                                                          | VAT on the gross before discount (wrong for a point-of-sale discount)            |
| 7   | Coupons  | At most one coupon per order.                                                                                                                                                                                                                                             | Stacking (order of application undefined)                                        |
| 8   | Coupons  | Codes are unique per customer (`WELCOME10` exists twice) and case-insensitive.                                                                                                                                                                                            | Global codes (contradicts §6.1 nesting)                                          |
| 9   | Coupons  | Eligible = owned by this customer and `expired = false`.                                                                                                                                                                                                                  | —                                                                                |
| 10  | Coupons  | **Reusable** (user, 2026-12-07); `orders.coupon_id` records usage.                                                                                                                                                                                                        | Single-use hold/redeem (state for a rule the PM never stated)                    |
| 11  | Coupons  | Category coupon discounts only lines in its category; no matching line → `422 COUPON_NOT_APPLICABLE`.                                                                                                                                                                     | Silent zero discount (hides that the coupon did nothing)                         |
| 12  | Coupons  | Percentage 0 < p ≤ 100, max 2 decimals, stored as basis points. A 100% coupon still goes through "pay".                                                                                                                                                                   | A separate free-order flow                                                       |
| 13  | Coupons  | A coupon expired after ordering still applies to that order (the order holds a copy).                                                                                                                                                                                     | —                                                                                |
| 14  | Pricing  | Per line: net → discount (half-up) → VAT on taxable (half-up) → gross; totals are sums of lines.                                                                                                                                                                          | Rounding once on the total (lines would not add up on the email)                 |
| 15  | Pricing  | One pure `priceOrder()` for quote and order; the server always recomputes.                                                                                                                                                                                                | Trusting client totals                                                           |
| 16  | Pricing  | Lines copy product name, category, unit price, discount, VAT and amounts; the order copies the coupon code, percentage and category.                                                                                                                                      | Joining live product data (old orders would change)                              |
| 17  | Pricing  | The order uses the price current at creation; no "price changed, re-confirm" step.                                                                                                                                                                                        | Re-confirmation flow (not requested)                                             |
| 18  | Pricing  | Quantity 1–100 per product (checked after duplicate lines are merged), at most 50 lines.                                                                                                                                                                                  | Unlimited (abuse)                                                                |
| 19  | Stock    | Reserve at creation: `UPDATE … SET in_stock = in_stock - qty WHERE in_stock >= qty`, products in id order; any shortfall → `409 OUT_OF_STOCK`, whole order rolls back.                                                                                                    | Check at payment (people pay for items that are gone); `SELECT FOR UPDATE` first |
| 20  | Stock    | `allowSellingWhenOutOfStock` → decrement without the guard; stock may go negative (user).                                                                                                                                                                                 | Leave stock untouched (loses demand, breaks release on expiry)                   |
| 21  | Stock    | Expiry and cancel add the quantities back in the same transaction.                                                                                                                                                                                                        | —                                                                                |
| 22  | Stock    | A refund does not restock (money back ≠ goods back).                                                                                                                                                                                                                      | Restock on refund (a returns process, out of scope)                              |
| 23  | Payments | Outcome is simulated (`success` / `failure` in the request); every attempt is stored.                                                                                                                                                                                     | —                                                                                |
| 24  | Payments | A declined attempt leaves the order payable until it expires.                                                                                                                                                                                                             | Limiting attempts                                                                |
| 25  | Payments | Paying requires an `Idempotency-Key` (per order); same key + different outcome → `422`.                                                                                                                                                                                   | —                                                                                |
| 26  | Expiry   | 10 minutes from `created_at` (`ORDER_TTL_SECONDS`), not extended by failed attempts; times from the database clock.                                                                                                                                                       | App-server clocks (skew between instances)                                       |
| 27  | Expiry   | Paying checks `expires_at` itself → `409 ORDER_EXPIRED` even if the sweeper has not run.                                                                                                                                                                                  | Relying on the sweeper alone                                                     |
| 28  | Cancel   | ~~No cancel~~ — reversed by #48 (user).                                                                                                                                                                                                                                   |                                                                                  |
| 29  | Counters | `completedOrdersCount++` on payment; `abandonedOrdersCount++` on expiry or cancel; same transaction as the status change.                                                                                                                                                 | —                                                                                |
| 30  | Counters | A refund changes neither counter (user).                                                                                                                                                                                                                                  | Decrementing "completed" (rewrites history)                                      |
| 31  | Email    | One confirmation per paid order with lines, discount, VAT and total.                                                                                                                                                                                                      | —                                                                                |
| 32  | Email    | Email never blocks or undoes a payment (outbox, async).                                                                                                                                                                                                                   | Sending inside the payment request                                               |
| 33  | Refunds  | Full refunds only, only from `paid`; other states → `409 ORDER_NOT_REFUNDABLE`.                                                                                                                                                                                           | Partial refunds (out of scope)                                                   |
| 34  | Refunds  | No refund time limit.                                                                                                                                                                                                                                                     | A 14/30-day window (not given by the PM)                                         |
| 35  | Creation | The quote checks stock without reserving it; creation re-checks atomically.                                                                                                                                                                                               | Reserving at quote time                                                          |
| 36  | Creation | Idempotency key scoped per customer; same-key requests serialised by an advisory lock, unique index as backstop.                                                                                                                                                          | Unique index alone (the loser could fail on stock first)                         |
| 37  | Creation | "Same request" = same normalised cart (merged, sorted lines, normalised email/coupon); different body → `422 IDEMPOTENCY_KEY_REUSED`.                                                                                                                                     | Byte-for-byte body comparison                                                    |
| 38  | Creation | Another customer's coupon → `404 COUPON_NOT_FOUND`.                                                                                                                                                                                                                       | "Not yours" (lets anyone probe which codes exist)                                |
| 39  | API      | Malformed order ids → `404` like unknown ones; order list capped at the newest 100.                                                                                                                                                                                       | `400` for malformed ids; pagination (not needed at this scale)                   |
| 40  | Time     | `created_at` = transaction `now()`, `expires_at = created_at + TTL`.                                                                                                                                                                                                      | Client or app-server time                                                        |
| 41  | Creation | Prices read without locking product rows; the order keeps the price it read.                                                                                                                                                                                              | Locking products for reading                                                     |
| 42  | Payments | A declined payment returns `200` with `paymentStatus: "failed"` (user).                                                                                                                                                                                                   | `402 PAYMENT_DECLINED` (treats an expected outcome as an error)                  |
| 43  | Payments | A repeated payment key returns its original response even if the order changed since (user); only successful responses are stored.                                                                                                                                        | Re-executing (a retry could become a different operation)                        |
| 44  | Expiry   | Paying or cancelling an overdue order expires it on the spot (stock back, counter) and returns `409 ORDER_EXPIRED`; the error is thrown after commit.                                                                                                                     | Refusing only (stock blocked until the next sweep)                               |
| 45  | Expiry   | Reads show the stored status; an overdue order may read `pending_payment` for up to one sweep (5 s) (user).                                                                                                                                                               | Computing "expired" on read (two sources of truth)                               |
| 46  | Locking  | Pay/cancel/refund lock the order row (`FOR UPDATE`), then read status and `clock_timestamp()` after the lock is granted; the sweeper uses `SKIP LOCKED` in batches of 100; product and customer rows always locked in the same JS-sorted id order (not the DB collation). | Optimistic retries                                                               |
| 47  | Locking  | Status updates are conditional (`WHERE payment_status IN (allowed)`) even under the lock.                                                                                                                                                                                 | Unconditional updates (silent overwrite if a lock is ever forgotten)             |
| 48  | Cancel   | Customers can cancel `pending`/`failed` orders (user): payment `cancelled`, stock released, counted as abandoned (user); repeat is a no-op; paid → `409`.                                                                                                                 | Not counting it as abandoned                                                     |
| 49  | Coupons  | No coupon hold to release or consume (follows from #10).                                                                                                                                                                                                                  | —                                                                                |
| 50  | Email    | Outbox row inserted in the payment transaction, unique key `order-confirmation:<orderId>`.                                                                                                                                                                                | Enqueueing after commit (lost on a crash)                                        |
| 51  | Email    | At-least-once sending + provider dedupe by message key = one email.                                                                                                                                                                                                       | A transaction held open across the provider call                                 |
| 52  | Email    | Claim with a 60 s lease in one statement; results written only if `attempts` still matches the claim.                                                                                                                                                                     | Long-held row locks                                                              |
| 53  | Email    | Backoff `EMAIL_RETRY_BASE_MS × 2^(n−1)` (cap 10 min), `EMAIL_MAX_ATTEMPTS` then `dead`; `EMAIL_FAILURE_RATE` for demos.                                                                                                                                                   | Fixed retry interval                                                             |
| 54  | Dev/ops  | `/api/dev/*`: outbox, fake inbox, refunds, re-drive. On unless `NODE_ENV=production`; `ENABLE_DEV_ENDPOINTS` overrides; disabled → `404` (user).                                                                                                                          | Always on                                                                        |
| 55  | Refunds  | `POST /orders/:id/refund` → `202` + `refund_pending`; repeat → `200` with the same refund; one refund per order (user).                                                                                                                                                   | `200` for the first request                                                      |
| 56  | Refunds  | Backoff `REFUND_RETRY_BASE_MS`, `REFUND_MAX_ATTEMPTS` then `failed` (order stays `refund_pending`), re-drivable; `REFUND_FAILURE_RATE` for demos (user).                                                                                                                  | Retrying forever (a stuck refund nobody notices)                                 |
| 57  | Email    | Rendered at send time from the order's snapshot; no emails for refunds or cancellations (user).                                                                                                                                                                           | Storing the rendered body                                                        |
| 58  | Web      | Hand-written hash router (auto).                                                                                                                                                                                                                                          | react-router (a dependency for five pages)                                       |
| 59  | Web      | Customer chosen by email (seed emails suggested), kept in `localStorage` with the cart (auto).                                                                                                                                                                            | A login screen (auth out of scope)                                               |
| 60  | Web      | The browser never computes money: totals from `POST /orders/quote`; integer-only `formatMoney` (auto).                                                                                                                                                                    | Client-side totals                                                               |
| 61  | Web      | One idempotency key per distinct checkout; one per payment attempt, kept until a definite answer (auto).                                                                                                                                                                  | A new key per click (a retry after a timeout could double-order or double-pay)   |
| 62  | Web      | Countdown corrected by the server clock (HTTP `Date`); at zero the pay buttons are disabled (auto).                                                                                                                                                                       | Trusting the client clock                                                        |
| 63  | Web      | Polling only while something can change on its own (order 2 s, list 5 s, dev 3 s) (auto).                                                                                                                                                                                 | WebSockets/SSE (more moving parts for a demo)                                    |
| 64  | Web      | Buttons mirror the state machine; the server decides and its error is shown (auto).                                                                                                                                                                                       | —                                                                                |
| 65  | Web      | No Playwright test in the repo; component tests plus a hand-run browser check at 390/1280 px (auto).                                                                                                                                                                      | Playwright (browser download on every install)                                   |

## 3. State machine

The order status and payment status are stored separately; in this scope the order status follows the payment status, but
fulfilment states (shipped, delivered) would later change independently. Every change goes through `transition()`
(`packages/core/src/orders/state-machine.ts`), is applied under the order's row lock as a conditional update, and the status
pair is checked by a database CHECK.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> pending: order created
    pending --> failed: pay(failure)
    failed --> failed: pay(failure)
    pending --> paid: pay(success)
    failed --> paid: pay(success)
    pending --> expired: expires_at passed
    failed --> expired: expires_at passed
    pending --> cancelled: customer cancels
    failed --> cancelled: customer cancels
    paid --> refund_pending: refund requested
    refund_pending --> refunded: refund completed
    expired --> [*]
    cancelled --> [*]
    refunded --> [*]
```

| Payment status   | Order status      | Side effects in the same transaction                      |
| ---------------- | ----------------- | --------------------------------------------------------- |
| `pending`        | `pending_payment` | stock reserved                                            |
| `failed`         | `pending_payment` | payment attempt stored                                    |
| `paid`           | `confirmed`       | `completedOrdersCount++`, confirmation email row (outbox) |
| `expired`        | `cancelled`       | stock released, `abandonedOrdersCount++`                  |
| `cancelled`      | `cancelled`       | stock released, `abandonedOrdersCount++`                  |
| `refund_pending` | `confirmed`       | refund row recorded (a `failed` refund keeps this status) |
| `refunded`       | `refunded`        | refund marked succeeded                                   |

**Races:** payment, cancel and refund lock the order row and re-check status and `expires_at <= now()` under the lock; the
sweeper skips locked rows. Whoever holds the lock decides; the others see the new status (`409`) or skip the row.

## 4. Seed data is ours

Fena did not send the customers/products files that §6 says are provided. We wrote `seed/customers.json` (6 customers) and
`seed/products.json` (12 products) ourselves, strictly in the §6.1/§6.2 structures, to cover the edge cases:

| Edge case                                  | Seed row                                                            |
| ------------------------------------------ | ------------------------------------------------------------------- |
| GB delivery + EUR currency / IE + GBP      | `cus_003` Chloe / `cus_004` Declan                                  |
| Customer with no coupons                   | `cus_004` Declan                                                    |
| Expired coupon (all categories / category) | `SUMMER15` (`cus_001`), `TECH10` (`cus_005`)                        |
| Category coupons / null-category coupons   | `FURNI20`, `FURNI25`, `TECH15` / `WELCOME10`, `SAVE5`               |
| Same code held by two customers            | `WELCOME10` on `cus_001` and `cus_006`                              |
| Priced in GBP only / EUR only / not at all | `prd_007` / `prd_008` / `prd_012`                                   |
| Out of stock without / with backorders     | `prd_003` / `prd_004`                                               |
| Low stock with backorders; last unit       | `prd_011` (2); `prd_006` (1)                                        |
| Null-category products                     | `prd_009`, `prd_010`                                                |
| Rounding                                   | `prd_010` 499 × 20% = 99.8 → 100; `prd_009` €14.50 × 5% = 72.5 → 73 |

If Fena sends the real files, point the seed script at them (`SEED_DIR`).

## 5. API

| Method & path                                             | Purpose                                                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `GET /api/products?email=`                                | Catalogue; with an email: price in that customer's currency, `purchasable` |
| `POST /api/orders/quote`                                  | `{email, lines[], couponCode?}` → priced lines and totals; no side effects |
| `POST /api/orders` + `Idempotency-Key`                    | Create (re-price, reserve stock, start the window) → `201`; replay → `200` |
| `GET /api/orders?email=`                                  | A customer's orders, newest first (max 100)                                |
| `GET /api/orders/:id`                                     | Lines, totals, statuses, `expiresAt`, `confirmationEmail`, `refund`        |
| `POST /api/orders/:id/payments` + `Idempotency-Key`       | `{outcome}` → `200` with the order (declined included)                     |
| `POST /api/orders/:id/cancel`                             | Cancel an unpaid order → `200` (repeat is a no-op)                         |
| `POST /api/orders/:id/refund`                             | Full refund → `202`; repeat → `200`                                        |
| `GET /api/dev/emails`, `POST /api/dev/emails/:id/retry`   | Email outbox, fake inbox, re-drive a dead email (dev flag)                 |
| `GET /api/dev/refunds`, `POST /api/dev/refunds/:id/retry` | Refunds, re-drive a failed refund (dev flag)                               |
| `GET /api/health`                                         | Liveness and database readiness                                            |

Errors everywhere: `{ "error": { "code": "OUT_OF_STOCK", "message": "…", "details": {…} } }`; each code maps to one HTTP
status in `apps/api/src/infra/api-exception.filter.ts`.

## 6. Technology choices

- **Kept from the proposed stack:** TypeScript monorepo, NestJS (the worker is a Nest app with no HTTP server), Prisma +
  PostgreSQL, React + Vite, Vitest, docker-compose. Integration tests use a separate `fena_test` database migrated with the same
  `prisma migrate deploy` as production (_rejected:_ Testcontainers, slow on Windows for no gain here).
- **Changed:** no Redis/BullMQ (decision C below); no TanStack Query (two small hooks, `useLoad` and `useStoredState`, cover
  loading and polling for five pages); npm workspaces instead of pnpm (nothing extra to install).
- **Layout:** `packages/shared` (zod schemas, DTO types, money formatting; also used by the browser), `packages/core` (server-only:
  Prisma, config, all domain logic as plain functions/classes), `apps/api`, `apps/worker`, `apps/web`. Nest is a thin HTTP/DI
  shell, so the worker and the tests call the same domain code.
- **Pinned versions we know well** (TypeScript 5.9, Prisma 6, Nest 11, Vitest 3, Vite 7) rather than the newest majors; see the
  `npm audit` note in §7.
- **Database CHECK constraints** guard the money and status invariants (totals add up, prices positive or NULL, negative stock only
  with backorders, valid status pairs). Seeding is insert-only, so re-running it never resets stock or counters.

**Background processing: decision C (user, 2026-12-07).** §5 of the brief asks for a simple solution.

|                                      | A. Redis + BullMQ             | B. pg-boss                       | **C. Postgres tables + polling workers** |
| ------------------------------------ | ----------------------------- | -------------------------------- | ---------------------------------------- |
| Extra infrastructure                 | Redis                         | none                             | none                                     |
| Job recorded atomically with payment | needs outbox + relay to Redis | enqueue must join the Prisma txn | yes: the outbox row is the job           |
| Expiry                               | delayed job + sweeper         | delayed job + 1-min cron         | 5-second sweeper; `expires_at` is truth  |
| Retries / dead letters               | built in                      | built in                         | ~60 lines of our own, fully tested       |
| Safe with many workers               | yes                           | yes                              | yes (`SKIP LOCKED`, conditional updates) |

C has the fewest moving parts and no dual write; the cost is our own retry loop. ARCHITECTURE.md shows where a broker would
replace the polling in production.

## 7. Known limitations

- No authentication: anyone who knows an email sees its orders; anyone with an order id can pay, cancel or refund it (#1–#2).
- Pending orders hold stock for up to 10 minutes, so the last unit can be blocked by repeated orders; rate limiting is a
  production item.
- No price-change re-confirmation between quote and order (#17).
- Payment is simulated: no authorisation/capture, webhooks or 3-D Secure (#23).
- Negative stock for backorders may surprise the product module (#20).
- `/api/dev/*` has no authentication when enabled (#54).
- No email for refunds or cancellations; only the payment confirmation (#57).
- An overdue order reads `pending_payment` for up to one sweep interval (#45).
- Lock or connection-pool timeouts under heavy contention surface as `500 INTERNAL_ERROR`, not a retryable `503` (review finding).
- Rare: if a worker's 60 s lease expires mid-send and the retry then exhausts the attempts, an email the provider did accept can be
  marked `dead` (the inbox shows it; re-drive is harmless thanks to the message key) (review finding).
- A refund whose completion transaction throws stops the rest of that worker batch until the lease expires (review finding).
- `npm audit` reports 7 advisories (2 critical), all in dev-only tooling (Vitest 3, the Prisma 6 CLI). None ship in the API or
  worker runtime; the fixes are major upgrades (see PRODUCTION_READINESS).
