-- Site health: browsers' notes that a page's code didn't start, and each start and stop of the website and the worker (read on /admin/health).
-- CreateTable
CREATE TABLE "ClientReport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "ms" INTEGER NOT NULL,
    "hiddenMs" INTEGER NOT NULL,
    "nav" TEXT,
    "conn" TEXT,
    "readyState" TEXT NOT NULL,
    "pending" JSONB NOT NULL DEFAULT '[]',
    "failed" JSONB NOT NULL DEFAULT '[]',
    "pageBuild" TEXT,
    "tab" TEXT,
    "serverBuild" TEXT,
    "userId" TEXT,
    "ua" TEXT NOT NULL,

    CONSTRAINT "ClientReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServerBoot" (
    "id" TEXT NOT NULL,
    "process" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "instance" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "ServerBoot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientReport_createdAt_idx" ON "ClientReport"("createdAt");

-- CreateIndex
CREATE INDEX "ServerBoot_startedAt_idx" ON "ServerBoot"("startedAt");

