-- Add your family from photos: consent records, photo runs and their checked crops, the run and card each profile came from, and when a drawing read its photos.
-- AlterTable
ALTER TABLE "CharacterSheet" ADD COLUMN     "photosAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ChildProfile" ADD COLUMN     "consentRecordId" TEXT,
ADD COLUMN     "familyRunId" TEXT,
ADD COLUMN     "familySlot" TEXT;

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "wording" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyPhotoRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "consentId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "draft" JSONB,
    "photosLooked" INTEGER NOT NULL DEFAULT 0,
    "facesFound" INTEGER NOT NULL DEFAULT 0,
    "facesTooSmall" INTEGER NOT NULL DEFAULT 0,
    "dogsFound" INTEGER NOT NULL DEFAULT 0,
    "cropsChecked" INTEGER NOT NULL DEFAULT 0,
    "cropsRefused" INTEGER NOT NULL DEFAULT 0,
    "faceMoves" INTEGER NOT NULL DEFAULT 0,
    "peopleMade" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyPhotoRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyPhotoCrop" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "relaxedOk" BOOLEAN NOT NULL DEFAULT false,
    "faces" INTEGER,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamilyPhotoCrop_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConsentRecord_userId_idx" ON "ConsentRecord"("userId");

-- CreateIndex
CREATE INDEX "FamilyPhotoRun_userId_status_idx" ON "FamilyPhotoRun"("userId", "status");

-- CreateIndex
CREATE INDEX "FamilyPhotoRun_status_expiresAt_idx" ON "FamilyPhotoRun"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "FamilyPhotoCrop_runId_idx" ON "FamilyPhotoCrop"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "ChildProfile_familyRunId_familySlot_key" ON "ChildProfile"("familyRunId", "familySlot");

-- AddForeignKey
ALTER TABLE "ChildProfile" ADD CONSTRAINT "ChildProfile_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChildProfile" ADD CONSTRAINT "ChildProfile_familyRunId_fkey" FOREIGN KEY ("familyRunId") REFERENCES "FamilyPhotoRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyPhotoRun" ADD CONSTRAINT "FamilyPhotoRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyPhotoRun" ADD CONSTRAINT "FamilyPhotoRun_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "ConsentRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyPhotoCrop" ADD CONSTRAINT "FamilyPhotoCrop_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FamilyPhotoRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

