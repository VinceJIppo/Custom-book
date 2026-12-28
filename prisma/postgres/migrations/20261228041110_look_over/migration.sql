-- AlterTable
ALTER TABLE "Book" ADD COLUMN     "switchUsed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "approvalRemindedAt" TIMESTAMP(3),
ADD COLUMN     "approveBy" TIMESTAMP(3),
ADD COLUMN     "wordsReadyAt" TIMESTAMP(3),
ADD COLUMN     "wordsReminders" INTEGER NOT NULL DEFAULT 0;

