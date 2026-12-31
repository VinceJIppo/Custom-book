-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN     "fixedNote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "fixedToldAt" TIMESTAMP(3);

