/**
 * Fills in the sign-up log for accounts made before it existed (one row each, safe to run
 * again). Runs at every deploy, after the migrations and before traffic arrives:
 *   npm run db:deploy
 */
import nextEnv from "@next/env";
nextEnv.loadEnvConfig(process.cwd());

async function main() {
  const { backfillSignupEvents } = await import("../lib/accounts/signupLog");
  const { db } = await import("../lib/db");
  await backfillSignupEvents();
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
