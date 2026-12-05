-- Newborn babies (drawn from a description instead of photos) and family pets (kind "pet").
-- AlterTable
ALTER TABLE "ChildProfile" ADD COLUMN     "babyLook" JSONB,
ADD COLUMN     "newborn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "species" TEXT;
