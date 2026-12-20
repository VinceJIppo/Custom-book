-- The time zone an admin's browser last said (lib/time), for the admin alert email's clock time; customers' accounts never store one.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "timeZone" TEXT;
