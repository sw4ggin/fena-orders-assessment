# Fena: Orders module

An Orders module for an e-commerce shop: server-side pricing with coupons and VAT, stock reservation, simulated payments with a
10-minute payment window, cancellation, confirmation emails through a transactional outbox, full refunds, and a React UI.
It runs locally on one machine but is built to run as several API and worker instances.

- How it is built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Decisions, assumptions and known limitations: [docs/DECISIONS.md](docs/DECISIONS.md)
- What production would need: [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md)
- The assessment brief: [docs/assessment.pdf](docs/assessment.pdf)

## Prerequisites

- Node.js 22 or newer (`node --version`)
- Docker Desktop, running (`docker info` should succeed)
- Free ports: 5433 (Postgres), 3000 (API), 5173 (web)

## Quick start

```bash
npm install
npm run dev
```

`npm run dev` creates `.env` from `.env.example` if it is missing, starts Postgres in Docker, applies the migrations, loads the
seed data, builds, and then runs the API, the worker and the web app together (stop them all with Ctrl+C).

- Web app: http://localhost:5173
- API: http://localhost:3000/api (health check: http://localhost:3000/api/health)

## A tour

1. Open http://localhost:5173 and enter a customer email at the top. The seed customers are suggested; for example
   `alice@example.com` (GB, pays in GBP), `chloe@example.com` (GB, pays in EUR) or `brian@example.ie` (IE, pays in EUR, 23% VAT).
2. Add products to the cart. Some cannot be bought on purpose: the Walnut Bookshelf is out of stock, the Smart Desk Lamp is only
   sold in EUR, the Discontinued Side Table has no price.
3. In the cart, try coupons: Alice has `WELCOME10` (10% off everything), `FURNI20` (20% off furniture only) and `SUMMER15` (expired).
   Totals are always calculated by the server.
4. Place the order. The order page counts down the 10-minute payment window. Try **Simulate declined payment** (the order stays
   payable), then **Pay now**. The confirmation email appears as sent within a few seconds.
5. **Request refund** on the paid order; it completes in the background. Or place another order and **Cancel** it.
6. **My orders** lists the customer's orders. **Mailbox** shows the email queue, the fake provider's inbox and refunds.

Seed customers and their coupons are in [`seed/customers.json`](seed/customers.json); products in
[`seed/products.json`](seed/products.json). The seed data was written by us (DECISIONS §4).

## Demo: expiry, retries and failures

The defaults are realistic (10-minute window, worker polling every 5 s, no failures). To watch the background behaviour quickly,
edit `.env` and restart `npm run dev`:

```ini
# Orders expire after one minute; the worker checks twice a second.
ORDER_TTL_SECONDS=60
WORKER_POLL_INTERVAL_MS=500
# Half the email sends fail, so you see retries (1 = every send fails: watch them go dead).
EMAIL_FAILURE_RATE=0.5
EMAIL_RETRY_BASE_MS=500
EMAIL_MAX_ATTEMPTS=3
# Every refund fails: watch it reach "failed", then re-drive it from the Mailbox.
REFUND_FAILURE_RATE=1
REFUND_MAX_ATTEMPTS=3
```

Then pay an order and open **Mailbox**: emails retry with growing delays, a dead email or failed refund gets a **Re-drive** button
(set the failure rates back to 0 and restart first, or the re-driven item fails again).

**Stop the old worker before starting one with new settings.** Every running worker processes the same queue, so a worker
left running with old settings (for example from a second terminal) keeps failing or retrying items. Ctrl+C in the `npm run dev`
terminal stops everything it started.

## Commands

| Command                                                       | What it does                                                         |
| ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `npm run dev`                                                 | Everything above: infra, migrations, seed, build, API + worker + web |
| `npm test`                                                    | Build, then all tests: unit, integration (real Postgres) and web     |
| `npm run typecheck` / `npm run lint` / `npm run format:check` | Static checks                                                        |
| `npm run infra:up` / `npm run infra:down`                     | Start / stop Postgres (data is kept)                                 |
| `npm run infra:reset`                                         | Stop Postgres and **delete all data** (next `npm run dev` re-seeds)  |
| `npm run db:migrate` / `npm run db:seed`                      | Apply migrations / insert seed data (safe to repeat)                 |

`npm test` needs Postgres running (`npm run infra:up`, or leave `npm run dev` running). Integration tests use a separate
`fena_test` database in the same container and never touch your dev data.

## Configuration

All settings are environment variables, read from `.env` (see [`.env.example`](.env.example) for the full list with comments).

| Variable                                      | Default                          | Meaning                                                      |
| --------------------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| `DATABASE_URL`, `TEST_DATABASE_URL`           | local Docker Postgres            | Dev and test databases                                       |
| `API_PORT`                                    | `3000`                           | API port (the web dev server proxies `/api` to 3000)         |
| `ORDER_TTL_SECONDS`                           | `600`                            | Payment window                                               |
| `WORKER_POLL_INTERVAL_MS`                     | `5000`                           | How often the worker loops run                               |
| `EMAIL_FAILURE_RATE`, `REFUND_FAILURE_RATE`   | `0`                              | Fake providers: chance (0–1) that a call fails               |
| `EMAIL_MAX_ATTEMPTS`, `REFUND_MAX_ATTEMPTS`   | `5`                              | Attempts before an email is `dead` / a refund is `failed`    |
| `EMAIL_RETRY_BASE_MS`, `REFUND_RETRY_BASE_MS` | `2000`                           | Backoff base: delay = base × 2^(attempt − 1), max 10 minutes |
| `ENABLE_DEV_ENDPOINTS`                        | on, off if `NODE_ENV=production` | `/api/dev/*` (outbox, inbox, refunds, re-drive)              |

## Project layout

```
apps/api        NestJS HTTP API (controllers, error mapping)
apps/worker     Nest app without HTTP: expiry sweeper, email outbox, refunds
apps/web        React + Vite single-page app
packages/core   Server-side domain logic, Prisma schema and migrations, seed loader
packages/shared Types, request schemas and money formatting shared with the browser
seed/           Seed customers and products (§6 structures)
docs/           Brief, decisions, architecture, production readiness, AI notes
```

## Troubleshooting

- **`docker compose up` fails / "Cannot connect to the Docker daemon"**: start Docker Desktop and wait until it is running.
- **Port 5433, 3000 or 5173 already in use**: stop the other process, or change the port in `.env` / `docker-compose.yml`.
- **Data looks odd after experiments**: `npm run infra:reset`, then `npm run dev` starts from a fresh seed.
- **Tests fail with a connection error**: Postgres is not running; `npm run infra:up`.
