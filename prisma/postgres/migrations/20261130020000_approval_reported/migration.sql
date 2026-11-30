-- AlterTable
ALTER TABLE "User" ADD COLUMN     "approvalReportedAt" TIMESTAMP(3);

-- Backfill: accounts the old "accounts are waiting" email already covered count as named, so
-- the first email after this deploy doesn't list them again. The old email named every account
-- that asked after the newest recorded send, looking back two days when there was none, so
-- accounts that asked after that point were not named yet and stay unmarked.
UPDATE "User"
SET "approvalReportedAt" = "approvalRequestedAt"
WHERE "approvalRequestedAt" IS NOT NULL
  AND "approvalRequestedAt" <= COALESCE(
    (SELECT MAX("createdAt") FROM "RateEvent" WHERE "kind" = 'admin.approval.email' AND "key" = 'sent'),
    (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 days'
  );
