-- One link to several of an order's books, each its own wrapped present (lib/books/pile.ts).
ALTER TABLE "Order" ADD COLUMN     "gift" JSONB,
ADD COLUMN     "giftKey" TEXT;

-- CreateIndex
CREATE INDEX "Order_giftKey_idx" ON "Order"("giftKey");
