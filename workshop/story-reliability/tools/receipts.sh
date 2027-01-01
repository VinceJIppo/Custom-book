#!/bin/bash
# Writes the receipts of the 20 live stories from what was found (passed/, owner-approved.json and park.json), for their files as they are now.
cd "$(git rev-parse --show-toplevel)"; W=workshop/story-reliability
for f in $W/passed/*.json; do npm run -s story-receipt -- --story "$(basename "$f" .json)" --parts "$f" || exit 1; done
node -e 'for (const f of ["owner-approved", "park"]) for (const [s, why] of Object.entries(require("./'$W'/" + f + ".json"))) console.log(s + "\t" + why)' | while IFS=$'\t' read -r s why; do npm run -s story-receipt -- --story "$s" --parked "$why" < /dev/null || exit 1; done
npx tsx scripts/check-receipts.ts
