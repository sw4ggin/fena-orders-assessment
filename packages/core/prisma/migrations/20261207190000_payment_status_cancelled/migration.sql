-- A pending order the customer cancelled (docs/DECISIONS.md #48).
-- Separate migration: Postgres cannot use a new enum value in the transaction that adds it.
ALTER TYPE "PaymentStatus" ADD VALUE 'cancelled';
