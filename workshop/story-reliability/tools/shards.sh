#!/bin/bash
# Runs the whole vitest suite in 4 separate copies at once (own database and storage each).
# node_modules is hard-linked once per package-lock; the code is copied fresh every time.
R=$(git rev-parse --show-toplevel); B=$(dirname "$R")/.story-shards; S=$B/logs; mkdir -p $S
mkdir -p $B; cd $R; LOCK=$(cat package-lock.json prisma/schema.prisma | sha1sum | cut -c1-12)
prep() { d=$B/$1; mkdir -p $d
  if [ "$(cat $d/.lock 2>/dev/null)" != "$LOCK" ]; then rm -rf $d/node_modules; cp -al node_modules $d/node_modules; rm -rf $d/node_modules/.vite $d/node_modules/.cache $d/node_modules/.prisma; cp -a node_modules/.prisma $d/node_modules/.prisma; fi
  find $d -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
  tar cf - --exclude=./node_modules --exclude=./.git --exclude=./.next --exclude=./story-lab --exclude=.data --exclude=./test-results . | tar xf - -C $d; mkdir -p $d/prisma/.data; echo $LOCK > $d/.lock; }
for i in 1 2 3 4; do prep $i & done; wait
fail=0; pids=()
for i in 1 2 3 4; do ( cd $B/$i && npx vitest run --shard=$i/4 > $S/shard$i.txt 2>&1 ) & pids+=($!); done
for p in "${pids[@]}"; do wait $p || fail=1; done
grep -hE "Test Files|  Tests |FAIL " $S/shard?.txt | sort -u | head -60
echo "exit $fail"
exit $fail
