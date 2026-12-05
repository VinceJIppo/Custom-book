-- A drawing made while the profile was a newborn (from the description) is the baby's alone: unticking
-- newborn starts the character afresh from photos, with its own tries.
-- AlterTable
ALTER TABLE "CharacterSheet" ADD COLUMN     "newborn" BOOLEAN NOT NULL DEFAULT false;
-- Drawings already made for a newborn were drawn from the description.
UPDATE "CharacterSheet" SET "newborn" = true WHERE "childId" IN (SELECT "id" FROM "ChildProfile" WHERE "newborn" = true);
