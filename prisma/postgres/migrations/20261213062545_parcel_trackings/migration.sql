-- Every parcel's tracking when an order's books ship in more than one.
-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "trackings" JSONB;

