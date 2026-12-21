-- The date an account first opened StoryStar as the installed home screen app while signed in (app/api/home-screen-app/route.ts writes it once), so the "put StoryStar on your home screen" tips stop in the browser too.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "homeScreenAppAt" TIMESTAMP(3);

