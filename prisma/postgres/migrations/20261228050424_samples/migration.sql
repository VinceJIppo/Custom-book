-- CreateTable
CREATE TABLE "SampleDraft" (
    "storyId" TEXT NOT NULL,
    "round" TEXT NOT NULL,
    "people" JSONB NOT NULL DEFAULT '[]',
    "bookId" TEXT,
    "problem" TEXT,
    "toldAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SampleDraft_pkey" PRIMARY KEY ("storyId")
);

-- CreateTable
CREATE TABLE "SampleBook" (
    "storyId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "cover" TEXT NOT NULL,
    "view" JSONB NOT NULL,
    "version" TEXT NOT NULL,
    "contentKey" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SampleBook_pkey" PRIMARY KEY ("storyId")
);

