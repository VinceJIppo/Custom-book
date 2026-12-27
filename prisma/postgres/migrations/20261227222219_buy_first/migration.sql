-- AlterTable
ALTER TABLE "Book" ADD COLUMN     "pictureChanges" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "storyRewrites" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "prepaid" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "printApprovedAt" TIMESTAMP(3);

