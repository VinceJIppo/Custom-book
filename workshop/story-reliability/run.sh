#!/usr/bin/env bash
# Runs the jobs in next.json, up to 3 at once, each with its own database, one results folder per job.
#   bash workshop/story-reliability/run.sh <next.json> <results folder>
# Only the scripts named in the case below can run. Writes costs.jsonl: what each job cost, or its whole
# limit when that can't be told (a crash, or a script that doesn't say).
set -uo pipefail
next=$1 out=$2
mkdir -p "$out" .data

one() { # id, script, dollar limit, then the script's own options
  local id=$1 script=$2 max=$3 dir="$out/$1"
  shift 3
  mkdir -p "$dir"
  case "$script" in
    # A script named here must take --max and --out, stop at --max, and write result.json with costUsd.
    story-e2e | check-tiles) set -- "$@" --max "$max" --out "$dir" ;;
    *) echo "Not an approved script" > "$dir/log.txt"; echo '{"costUsd":0}' > "$dir/result.json"; return ;;
  esac
  # Only a job that asks for pictures gets the real painter: a words job would pay for its people's drawings.
  [[ " $* " == *" --paint "* || " $* " == *" pictures "* || "$script" == check-tiles ]] || export IMAGE_PROVIDER=mock
  export DATABASE_URL="file:./.data/$id.db" STORAGE_LOCAL_DIR=".data/storage-$id"
  if ! { npx prisma db push --skip-generate && npx tsx prisma/seed.ts; } > "$dir/setup.txt" 2>&1; then echo '{"costUsd":0}' > "$dir/result.json"; return; fi
  timeout -k 30 100m npx tsx "scripts/$script.ts" "$@" > "$dir/log.txt" 2>&1
  echo $? > "$dir/exit.txt"
}

count=$(jq '.jobs | length' "$next")
for ((i = 0; i < count; i++)); do
  job=$(jq -c ".jobs[$i]" "$next")
  id=$(jq -r .id <<< "$job") max=$(jq -r .max <<< "$job")
  if [[ ! "$id" =~ ^[a-z0-9-]{1,40}$ || ! "$max" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then echo "Job $i: bad id or max"; exit 2; fi
  mapfile -t args < <(jq -r '.args[]' <<< "$job")
  while (( $(jobs -rp | wc -l) >= 3 )); do sleep 1; done
  one "$id" "$(jq -r .script <<< "$job")" "$max" "${args[@]}" &
done
wait

fail=0
: > "$out/costs.jsonl"
while IFS=$'\t' read -r id max; do
  [ "$(cat "$out/$id/exit.txt" 2>/dev/null)" = 0 ] || { fail=1; echo "FAILED $id"; }
  usd=$(jq -r 'if type == "array" then (map(.costUsd) | add) else .costUsd end // empty' "$out/$id/result.json" 2>/dev/null)
  jq -nc --arg id "$id" --argjson usd "${usd:-$max}" --arg known "${usd:+yes}" '{id: $id, usd: $usd, known: ($known == "yes")}' >> "$out/costs.jsonl"
  tail -n 1 "$out/$id/log.txt" 2>/dev/null | cut -c1-300
done < <(jq -r '.jobs[] | [.id, .max] | @tsv' "$next")
exit $fail
