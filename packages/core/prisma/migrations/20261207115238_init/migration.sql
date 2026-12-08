-- CreateEnum
CREATE TYPE "Country" AS ENUM ('GB', 'IE');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('GBP', 'EUR');

-- CreateEnum
CREATE TYPE "Category" AS ENUM ('furniture', 'electronics');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('pending_payment', 'confirmed', 'cancelled', 'refunded');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('pending', 'failed', 'paid', 'expired', 'refund_pending', 'refunded');

-- CreateEnum
CREATE TYPE "PaymentOutcome" AS ENUM ('success', 'failure');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('pending', 'succeeded');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'sent', 'dead');

-- CreateTable
CREATE TABLE "customers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "delivery_country" "Country" NOT NULL,
    "order_currency" "Currency" NOT NULL,
    "completed_orders_count" INTEGER NOT NULL DEFAULT 0,
    "abandoned_orders_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" UUID NOT NULL,
    "customer_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "expired" BOOLEAN NOT NULL,
    "discount_bp" INTEGER NOT NULL,
    "category" "Category",

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "short_description" TEXT NOT NULL,
    "in_stock" INTEGER NOT NULL,
    "allow_selling_when_out_of_stock" BOOLEAN NOT NULL,
    "category" "Category",
    "price_gbp_minor" INTEGER,
    "price_eur_minor" INTEGER,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vat_rates" (
    "country" "Country" NOT NULL,
    "rate_bp" INTEGER NOT NULL,

    CONSTRAINT "vat_rates_pkey" PRIMARY KEY ("country")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "customer_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "delivery_country" "Country" NOT NULL,
    "vat_rate_bp" INTEGER NOT NULL,
    "coupon_id" UUID,
    "coupon_code" TEXT,
    "discount_bp" INTEGER,
    "subtotal_minor" INTEGER NOT NULL,
    "discount_minor" INTEGER NOT NULL,
    "vat_minor" INTEGER NOT NULL,
    "total_minor" INTEGER NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'pending_payment',
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "paid_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_lines" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "category" "Category",
    "unit_price_minor" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "net_minor" INTEGER NOT NULL,
    "discount_minor" INTEGER NOT NULL,
    "vat_minor" INTEGER NOT NULL,
    "gross_minor" INTEGER NOT NULL,

    CONSTRAINT "order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "outcome" "PaymentOutcome" NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'pending',
    "amount_minor" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_outbox" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "message_key" TEXT NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sent_emails" (
    "id" UUID NOT NULL,
    "message_key" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sent_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customers_email_key" ON "customers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_customer_id_code_key" ON "coupons"("customer_id", "code");

-- CreateIndex
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "orders_payment_status_expires_at_idx" ON "orders"("payment_status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_customer_id_idempotency_key_key" ON "orders"("customer_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "order_lines_order_id_idx" ON "order_lines"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_order_id_idempotency_key_key" ON "payment_attempts"("order_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_order_id_key" ON "refunds"("order_id");

-- CreateIndex
CREATE INDEX "refunds_status_next_attempt_at_idx" ON "refunds"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_outbox_message_key_key" ON "email_outbox"("message_key");

-- CreateIndex
CREATE INDEX "email_outbox_status_next_attempt_at_idx" ON "email_outbox"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "sent_emails_message_key_key" ON "sent_emails"("message_key");

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written constraints Prisma cannot express. The database is the last line
-- of defence for money and state invariants (docs/DECISIONS.md §2–§4).
-- ---------------------------------------------------------------------------

-- Normalised identifiers, so lookups are case-insensitive and uniqueness is real.
ALTER TABLE "customers" ADD CONSTRAINT "customers_email_normalised" CHECK ("email" = lower(btrim("email")));
ALTER TABLE "coupons"   ADD CONSTRAINT "coupons_code_normalised"    CHECK ("code" = upper(btrim("code")));

-- Percentages in basis points.
ALTER TABLE "coupons"   ADD CONSTRAINT "coupons_discount_bp_range"  CHECK ("discount_bp" > 0 AND "discount_bp" <= 10000);
ALTER TABLE "vat_rates" ADD CONSTRAINT "vat_rates_rate_bp_range"    CHECK ("rate_bp" >= 0 AND "rate_bp" <= 10000);

-- Prices are positive when present; NULL means "not sold in this currency".
ALTER TABLE "products" ADD CONSTRAINT "products_price_gbp_positive" CHECK ("price_gbp_minor" IS NULL OR "price_gbp_minor" > 0);
ALTER TABLE "products" ADD CONSTRAINT "products_price_eur_positive" CHECK ("price_eur_minor" IS NULL OR "price_eur_minor" > 0);
-- Stock may only go negative for products that allow backorders (DECISIONS #20).
ALTER TABLE "products" ADD CONSTRAINT "products_stock_non_negative" CHECK ("in_stock" >= 0 OR "allow_selling_when_out_of_stock");

ALTER TABLE "customers" ADD CONSTRAINT "customers_counters_non_negative"
  CHECK ("completed_orders_count" >= 0 AND "abandoned_orders_count" >= 0);

-- Order money adds up.
ALTER TABLE "orders" ADD CONSTRAINT "orders_amounts_non_negative"
  CHECK ("subtotal_minor" >= 0 AND "discount_minor" >= 0 AND "vat_minor" >= 0 AND "total_minor" >= 0);
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_adds_up"
  CHECK ("total_minor" = "subtotal_minor" - "discount_minor" + "vat_minor");
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_amounts_add_up"
  CHECK ("net_minor" = "unit_price_minor" * "quantity"
     AND "discount_minor" BETWEEN 0 AND "net_minor"
     AND "vat_minor" >= 0
     AND "gross_minor" = "net_minor" - "discount_minor" + "vat_minor");

-- Order status and payment status only move together (state table in DECISIONS §3).
ALTER TABLE "orders" ADD CONSTRAINT "orders_status_matches_payment" CHECK (
     ("payment_status" IN ('pending', 'failed')          AND "status" = 'pending_payment')
  OR ("payment_status" IN ('paid', 'refund_pending')     AND "status" = 'confirmed')
  OR ("payment_status" = 'expired'                       AND "status" = 'cancelled')
  OR ("payment_status" = 'refunded'                      AND "status" = 'refunded')
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_paid_at_set_when_paid"
  CHECK (("paid_at" IS NOT NULL) = ("payment_status" IN ('paid', 'refund_pending', 'refunded')));
