-- An admin can reset one account's daily limits: today's spend and books started count from this moment.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "dailyLimitFrom" TIMESTAMP(3);
