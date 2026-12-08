-- The order keeps its own copy of the coupon's category, like the code and percentage, so later edits
-- to the coupon do not change how an existing order is described (docs/DECISIONS.md #16).
ALTER TABLE "orders" ADD COLUMN "coupon_category" "Category";
UPDATE "orders" o SET "coupon_category" = c."category" FROM "coupons" c WHERE o."coupon_id" = c."id";
