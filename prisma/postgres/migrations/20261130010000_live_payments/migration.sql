-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "live" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CreditPurchase" ADD COLUMN     "live" BOOLEAN NOT NULL DEFAULT false;

-- Payments taken before this column existed: Stripe checkouts made with live keys have ids that
-- start with cs_live_. Test-card payments (cs_test_ and the offline checkout) stay false, and so
-- do orders paid fully with credits.
UPDATE "Order" SET "live" = true WHERE "paidAt" IS NOT NULL AND left("checkoutSessionId", 8) = 'cs_live_';
UPDATE "CreditPurchase" SET "live" = true WHERE "paidAt" IS NOT NULL AND left("checkoutSessionId", 8) = 'cs_live_';
