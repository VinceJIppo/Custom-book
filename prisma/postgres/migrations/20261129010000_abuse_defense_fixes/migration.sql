-- One sign-up log row per account: keep the earliest if the web and worker both filled one in.
DELETE FROM "SignupEvent" a USING "SignupEvent" b
WHERE a."userId" = b."userId" AND (a."createdAt", a."id") > (b."createdAt", b."id");

-- DropIndex
DROP INDEX "SignupEvent_userId_idx";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "moneyLockUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "SpendLog" ADD COLUMN     "admin" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "CreditPurchase_paymentRef_idx" ON "CreditPurchase"("paymentRef");

-- CreateIndex
CREATE UNIQUE INDEX "SignupEvent_userId_key" ON "SignupEvent"("userId");
