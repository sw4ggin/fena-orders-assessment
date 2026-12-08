-- Status pairs from the state machine (docs/DECISIONS.md §3), now including a cancelled payment.
ALTER TABLE "orders" DROP CONSTRAINT "orders_status_matches_payment";
ALTER TABLE "orders" ADD CONSTRAINT "orders_status_matches_payment" CHECK (
     ("payment_status" IN ('pending', 'failed')          AND "status" = 'pending_payment')
  OR ("payment_status" IN ('paid', 'refund_pending')     AND "status" = 'confirmed')
  OR ("payment_status" IN ('expired', 'cancelled')       AND "status" = 'cancelled')
  OR ("payment_status" = 'refunded'                      AND "status" = 'refunded')
);
