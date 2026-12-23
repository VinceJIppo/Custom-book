-- AlterTable
ALTER TABLE "BookExport" ADD COLUMN     "booklet" JSONB,
ADD COLUMN     "bookletStatus" TEXT NOT NULL DEFAULT 'none';

