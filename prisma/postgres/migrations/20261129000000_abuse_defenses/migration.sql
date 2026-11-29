-- CreateTable
CREATE TABLE "SignupEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailKeyHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "decision" TEXT NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignupEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateEvent" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RateEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpendLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "payer" BOOLEAN NOT NULL DEFAULT false,
    "costUsd" DOUBLE PRECISION NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpendLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SignupEvent_createdAt_idx" ON "SignupEvent"("createdAt");

-- CreateIndex
CREATE INDEX "SignupEvent_emailKeyHash_idx" ON "SignupEvent"("emailKeyHash");

-- CreateIndex
CREATE INDEX "SignupEvent_ipHash_createdAt_idx" ON "SignupEvent"("ipHash", "createdAt");

-- CreateIndex
CREATE INDEX "SignupEvent_userId_idx" ON "SignupEvent"("userId");

-- CreateIndex
CREATE INDEX "RateEvent_kind_key_createdAt_idx" ON "RateEvent"("kind", "key", "createdAt");

-- CreateIndex
CREATE INDEX "RateEvent_createdAt_idx" ON "RateEvent"("createdAt");

-- CreateIndex
CREATE INDEX "SpendLog_createdAt_idx" ON "SpendLog"("createdAt");

-- CreateIndex
CREATE INDEX "SpendLog_userId_createdAt_idx" ON "SpendLog"("userId", "createdAt");

