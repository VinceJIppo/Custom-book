-- CreateTable
CREATE TABLE "SiteState" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteState_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "Book_status_updatedAt_idx" ON "Book"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "CreditPurchase_userId_status_idx" ON "CreditPurchase"("userId", "status");

-- CreateIndex
CREATE INDEX "LoginToken_createdAt_idx" ON "LoginToken"("createdAt");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

