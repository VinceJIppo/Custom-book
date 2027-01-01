-- AlterTable
ALTER TABLE "User" ADD COLUMN     "previewsUsed" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "BookPreview" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "opening" JSONB,
    "title" TEXT,
    "drawnFrom" TEXT NOT NULL DEFAULT '',
    "coverKey" TEXT,
    "page1Key" TEXT,
    "page1WorkingKey" TEXT,
    "page2Key" TEXT,
    "page2WorkingKey" TEXT,
    "readyAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookPreview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookPreview_bookId_key" ON "BookPreview"("bookId");

-- AddForeignKey
ALTER TABLE "BookPreview" ADD CONSTRAINT "BookPreview_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

