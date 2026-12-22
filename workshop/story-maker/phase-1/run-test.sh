#!/usr/bin/env bash
# Writes the three test stories of phase 1 at the same time (words only, no pictures; about $3.20 in all)
# and puts them, with a short log of each, in the folder given.
#
#   bash workshop/story-maker/phase-1/run-test.sh <folder>
#
# Needs StoryStar's writer key (see run-the-test.md). One story failing doesn't stop the other two:
# whatever was written is kept, and the exit code says whether all three worked. A story already in the folder
# is not written (or paid for) again, so running it a second time writes only what is missing.
set -uo pipefail
cd "$(dirname "$0")/../../.."
out="${1:?Say which folder to put the stories in}"
plan=workshop/story-maker/phase-1/telling-the-moon-planned.json
work=$(mktemp -d)
mkdir -p "$out"

write() { # name, then the options for the sample-stories script
  local name=$1
  shift
  [ -s "$out/$name.md" ] && return 0
  npx tsx scripts/sample-stories.ts "$@" --grownup "Mom:Mama:she" --json "$out/$name.json" > "$work/$name.log" 2>&1
}

write a-age-5-as-today --stories telling-the-moon:telling-the-moon --siblings "Oliver:3:he" & a=$!
write b-age-5-with-outline --file "$plan" --siblings "Oliver:3:he" & b=$!
write c-age-3-with-outline --file "$plan" --hero Nora --age 3 --pronouns she --siblings "" & c=$!

failed=0
for run in "a-age-5-as-today:$a" "b-age-5-with-outline:$b" "c-age-3-with-outline:$c"; do
  name=${run%%:*}
  if [ -s "$out/$name.md" ]; then
    echo "--- $name: already written"
    continue
  fi
  if wait "${run##*:}"; then
    # The script names its file by the time; the log says which one it was.
    cp "$(sed -n 's/^Saved \(story-lab\/sample-stories-.*\.md\)$/\1/p' "$work/$name.log")" "$out/$name.md" || failed=1
  else
    failed=1
    echo "FAILED: $name"
  fi
  echo "--- $name"
  tail -n 12 "$work/$name.log" | cut -c1-600
done
exit $failed
