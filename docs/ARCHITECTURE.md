# Architecture

## Production view

![Production architecture](architecture.png)

Source: [`architecture.mmd`](architecture.mmd) (also exported as [`architecture.svg`](architecture.svg)). To regenerate:
`npx -p @mermaid-js/mermaid-cli mmdc -i docs/architecture.mmd -o docs/architecture.png -b white -s 2`.

```mermaid
flowchart TB
    customer([Customer]) --> web[Web app: React SPA on a CDN]
    support([Support / ops]) --> ops[Ops console]
    web -- HTTPS JSON --> gw[Load balancer / API gateway: TLS, auth, rate limits]
    ops --> gw
    gw -.- idp[Identity provider]
    gw --> api[Orders API x N]
    api -- one transaction per command --> pg[(PostgreSQL)]
    worker[Worker x N: expiry, outbox, refunds] -- polls with SKIP LOCKED --> pg
    pg -.-> replica[(Replica + PITR backups)]
    api -- payment, idempotency key --> pay[Payment provider]
    pay -. webhooks .-> gw
    worker -- refund, refund id as key --> pay
    worker -- send, message key --> mail[Email provider]
    api -- customers, products, coupons --> catalog[Customer and product modules]
    api -.-> obs[Observability]
    worker -.-> obs
```

## Components

| Component                      | Responsibility                                                                                                                                                                           | Status                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Web app (`apps/web`)           | Catalogue and cart, checkout with server quote and coupon, order page (countdown, pay/decline, cancel, refund, email and refund status), orders list, dev mailbox. Never computes money. | **Implemented** (Vite dev server locally; static files on a CDN in production)                                   |
| Orders API (`apps/api`)        | Validates requests (zod), maps domain errors to HTTP, and calls the domain code in `packages/core`. Stateless: any number of instances.                                                  | **Implemented**                                                                                                  |
| Domain core (`packages/core`)  | Pricing, order creation with stock reservation and idempotency, state machine, payments, cancel, expiry, outbox, refunds. Shared by API and worker.                                      | **Implemented**                                                                                                  |
| Worker (`apps/worker`)         | Three polling loops: expiry sweeper, email outbox sender, refund processor. Holds no state; any number of instances (`SKIP LOCKED`).                                                     | **Implemented**                                                                                                  |
| PostgreSQL                     | System of record and job store: orders, lines, payment attempts, outbox, refunds; CHECK constraints guard money and status invariants; `now()` is the clock.                             | **Implemented** (one Docker container locally; managed Postgres with a replica and PITR in production)           |
| Payment provider               | Authorise/capture payments, refunds, webhooks.                                                                                                                                           | **Simulated**: the client chooses `success`/`failure`; refunds call a fake provider (`REFUND_FAILURE_RATE`)      |
| Email provider                 | Deliver the confirmation email, deduplicating by message key.                                                                                                                            | **Simulated**: a fake provider writing to `sent_emails` (unique key), failure injection via `EMAIL_FAILURE_RATE` |
| Customer and product modules   | Own customers, coupons, products, stock (another team's code, §6).                                                                                                                       | **Simulated** by tables in the same database, filled from `seed/`                                                |
| Ops console                    | See dead emails and failed refunds; re-drive them.                                                                                                                                       | **Simulated** by `/api/dev/*` and the Mailbox page (unauthenticated; off when `NODE_ENV=production`)             |
| API gateway, identity provider | TLS, authentication of customers and staff, rate limiting, WAF.                                                                                                                          | **To be introduced**                                                                                             |
| Observability                  | Structured logs, metrics (sweep lag, outbox depth, dead letters, failed refunds), traces, alerts.                                                                                        | **To be introduced** (workers log counts today)                                                                  |
| Message broker                 | Only if polling becomes a bottleneck; the outbox rows stay the source and a relay publishes them.                                                                                        | **To be introduced if needed**                                                                                   |

## Local view

`npm run dev` runs the same processes as production, on one machine:

| Process                            | Port          | Command              |
| ---------------------------------- | ------------- | -------------------- |
| PostgreSQL 16 (Docker)             | 5433          | `npm run infra:up`   |
| API                                | 3000 (`/api`) | `npm run dev:api`    |
| Worker                             | —             | `npm run dev:worker` |
| Web (Vite, proxies `/api` to 3000) | 5173          | `npm run dev:web`    |

## Data flows

### Create an order

1. The browser asks for a **quote** (`POST /orders/quote`) whenever the cart or coupon changes: server-side pricing, a non-binding
   stock check, no writes.
2. **Place order** sends `POST /orders` with an `Idempotency-Key` (one per distinct checkout). In one transaction the API takes an
   advisory lock on (customer, key), returns the existing order if the key was used, re-prices, decrements stock with a conditional
   update per product (in id order), reads `now()` and inserts the order with `expires_at = now() + 10 min` and copies of all prices.
3. Any failure (unknown product, coupon not applicable, out of stock) rolls back everything; nothing is reserved.

### Pay

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant E as Email provider
    B->>A: POST /orders/:id/payments {outcome} + Idempotency-Key
    A->>P: BEGIN; SELECT order FOR UPDATE
    alt key seen before
        A-->>B: 200, stored response (Idempotent-Replayed)
    else overdue
        A->>P: expire order, release stock, abandoned++ ; COMMIT
        A-->>B: 409 ORDER_EXPIRED
    else success
        A->>P: paid/confirmed, completed++, INSERT email_outbox, INSERT payment_attempt; COMMIT
        A-->>B: 200 order (paid)
    end
    loop every WORKER_POLL_INTERVAL_MS
        W->>P: claim due outbox rows (SKIP LOCKED, lease)
        W->>E: send(message key)
        W->>P: sent, or retry later with backoff, or dead
    end
```

A declined payment follows the success path but sets `failed` and writes no email; the order stays payable.

### Expire and cancel

- The **sweeper** claims overdue unpaid orders (`expires_at <= now()`) in batches with `FOR UPDATE SKIP LOCKED`, and in the same
  transaction sets `expired`/`cancelled`, adds the stock back and increments `abandoned_orders_count`. Orders a payment is holding are
  skipped; the payment decides them.
- **Cancel** (`POST /orders/:id/cancel`) does the same for one order under its row lock, with payment status `cancelled`.

### Refund

`POST /orders/:id/refund` (only from `paid`) moves the payment to `refund_pending` and inserts one `refunds` row, then returns
`202`. The worker claims due refunds like outbox rows, calls the provider with the refund id as its idempotency key and, in one
transaction, marks the refund `succeeded` and the order `refunded`. Failures back off; after `REFUND_MAX_ATTEMPTS` the refund is
`failed` (visible on the order and in the ops view) until it is re-driven.

## Data model

```mermaid
erDiagram
    customers ||--o{ coupons : owns
    customers ||--o{ orders : places
    orders ||--|{ order_lines : contains
    products ||--o{ order_lines : "copied into"
    orders ||--o{ payment_attempts : has
    orders ||--o| refunds : has
    coupons ||--o{ orders : "applied to"
    orders ||--o{ email_outbox : triggers
    customers {
        text id PK
        text email UK
        enum delivery_country
        enum order_currency
        int completed_orders_count
        int abandoned_orders_count
    }
    coupons {
        uuid id PK
        text customer_id FK
        text code "unique per customer, upper-case"
        bool expired
        int discount_bp
        enum category "nullable"
    }
    products {
        text id PK
        text name
        int in_stock "negative = backordered"
        bool allow_selling_when_out_of_stock
        int price_gbp_minor "nullable"
        int price_eur_minor "nullable"
    }
    orders {
        uuid id PK
        text customer_id FK
        text idempotency_key "unique per customer"
        text request_hash
        enum status
        enum payment_status
        int subtotal_minor
        int discount_minor
        int vat_minor
        int total_minor
        timestamptz expires_at
        timestamptz paid_at
    }
    order_lines {
        uuid id PK
        uuid order_id FK
        text product_id FK
        text product_name "copied"
        int unit_price_minor "copied"
        int quantity
        int gross_minor
    }
    payment_attempts {
        uuid id PK
        uuid order_id FK
        text idempotency_key "unique per order"
        enum outcome
        int response_status
        jsonb response_body
    }
    refunds {
        uuid id PK
        uuid order_id UK
        enum status "pending, succeeded, failed"
        int amount_minor
        int attempts
        timestamptz next_attempt_at
    }
    email_outbox {
        uuid id PK
        uuid order_id FK
        text message_key UK
        enum status "pending, sent, dead"
        int attempts
        timestamptz next_attempt_at
    }
```

Also: `vat_rates` (country → basis points) and `sent_emails` (the fake provider's mailbox, unique on `message_key`). Indexes for the
background work: `orders(payment_status, expires_at)`, `email_outbox(status, next_attempt_at)`, `refunds(status, next_attempt_at)`.
