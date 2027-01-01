# Story Reliability Playbook

How to test and fix every live StoryStar story, and how to bring in new ones, without asking the owner anything. The owner pastes `PROMPT.md`, which gives the permissions and the limits. This file gives the facts and the steps. Checked against the code on 2027-01-01. Code moves, so open a file before trusting a line here.

## What Is Going Wrong

20 stories are live (`themes/*.json` without `"hidden": true`). They pass every rule the app has and still confuse the owner, because the rules check names and wording, never sense.

**Words**

| Cause | Evidence |
|---|---|
| 19 of 20 stories are made up again for every child from one idea of at most 600 characters. None has a page plan, though the app supports one (`starters[].plan`). | In the one story tried both ways (Telling the Moon, age 5), a plan cut major faults at first review from 5 to 1, and all three blind readers chose the planned book (`workshop/story-maker/phase-1/results`) |
| Nobody reads the finished words. The editor asks for fixes twice, one last patch follows, and the book is done whatever is left. | 9 of 9 recorded books ended with the editor still asking for changes: 33 major faults at the first review, 31 at the second |
| The full rewrite often opens new holes, and the better draft is never kept. | `workshop/small-and-brave/round-6` |
| The editor's own fixes put in reasons and rules ("Grumbold never lets anyone win on purpose"). Planned stories are protected from this. The 11 quiet-wisdom stories have no editor note either. | `round-6/notes.md`, `lib/schemas/voices.ts` |
| Only the first step sees the owner's idea, so nothing later can notice the story drifting. | `lib/providers/anthropic/storyPrompts.ts` |
| Some story files disagree with themselves or with the age rules. | `wishing-garden.json`: who notices, the child or Pipkin. `best-seat-in-the-house.json`: "one try", but ages 6 to 8 must have two |

**Pictures**

| Cause | Evidence |
|---|---|
| Words alone do not hold a hard picture. | Baby's car seat from words: right in 3 of 9 seen from outside (now forbidden) and 6 of 8 from inside or through the open door. With a picture of the empty back seat to copy: 6 of 6 (`evidence/`) |
| The picture plan is written fresh for every family, and only its form is checked. A tidy wrong plan goes onto every page and then becomes the answer key for the check. | `directArt` in `lib/providers/anthropic/story.ts`, `lib/books/state.ts` |
| A page that fails its check is kept with a note (`PICTURE_CHECK` is "flag"). | `lib/config.ts`, `lib/jobs/handlers/illustrate.ts` |
| The check is told that a pose, which way a face turns, the order of people and exact distances are not mistakes unless a plan line says so. | `lib/providers/anthropic/vision.ts` |
| Nobody has measured how often the check itself is right. | No labelled set existed before `evidence/labels.json` |
| The cover and pages 1 and 2 can be painted before a parent buys: once, from words only, never checked. A bought book keeps them, and its other drawings are matched to them, so a mistake spreads. | `lib/jobs/handlers/preview.ts`, `paintedPages` in `lib/jobs/handlers/set.ts` |
| A new story goes on sale before any of its pages has been painted. | `lib/samples` |

Since 2027-01-01 the live app draws each returning place, change of clothes and made-up character once per book, and every page copies them (`lib/books/references.ts`, `lib/jobs/handlers/set.ts`). Build on that. Do not build a second system beside it. Its weak spot: those drawings are themselves painted from words, fresh for every book, so a wrong one is copied faithfully.

## The Idea Behind Every Fix

Decide once, check it hard, ship it with the story. In order of strength:

1. **A fixed picture** that ships with the story, for anything that must be right (a seat, a scale, a room, a made-up character).
2. **A fixed page plan** that ships with the story: what happens, who is there, and what must be true in the picture.
3. **A question with a yes or no answer** that the check must pass.
4. **Wording.** Use it last. If a fault survives one rewording, stop rewording and go up this list. Two rounds of better wording did nothing for the car's side view.

## Money

$50 in all for StoryStar's own AI calls (Anthropic and Google). Stop starting paid work at $47. Helpers inside the coding session, and the session looking at pictures itself, do not use this money, so they do all the judging.

| Part | Limit | Who | Buys |
|---|---|---|---|
| First real run of one story, and the app's own check on the evidence tiles | $2 | job | `giant-who-flipped-the-board` |
| Proof: words and picture plans for all 20, after the fixes | $23 | job | about $1.07 a story, and up to $0.10 for new reads |
| Second and third tries | $5 | job | about 4 runs |
| One whole book with everything real | $4.50 | job | a hard story that passed |
| New story rehearsal: words and plan for one family | $1.50 | job | |
| Fixed pictures that ship with stories | $1.50 | session | about 40 |
| Hard pages at 1K, and the people, places and clothes they copy | $9.50 | session | 48 pages twice ($4.25), the people ($2.20), the places and clothes those pages show ($1.50), repaints ($1.55) |
| Left alone for overshoot | $3 | | |

The job may spend $38.60 in all, which is its own cap (`CAP_USD`). The session may spend $8.40. (It was $36 and $11 until painting was measured at about $0.40 a story; the total is the same $47.) Neither can see the other, so never raise one share without lowering the other.

Keep `workshop/story-reliability/ledger.jsonl` for both: one line per paid thing, written at its highest likely cost and **pushed before** it starts, corrected after. Unknown cost counts as its full limit. If money runs short, protect the 20 story proof first, then the hard pages.

Two limits for customers' books: making a book may cost at most $0.50 more than today, and the words may take at most one minute longer. Measure both and report them. If a fix needs more, keep it switched off and say so.

## Setting Up

1. Read `STATUS.md` in this folder if it exists, and carry on from there. Otherwise create it: stage, what is done for each story, decisions taken, what is next. Save and push it after every plan, fix, judged batch, paid batch, story and release. The session can be cut off at any time, and the owner restarts it by pasting the same prompt.
2. Branch `claude/story-reliability`. If it is not on GitHub yet, start it from `origin/claude/voice-workshop`. Then merge the live branch, `origin/claude/storystar-picture-books-9kaqq8`, and merge it again before every release. Other sessions push to live too: never undo their work, never force push.
3. In a fresh clone: `npm ci`, and `cp .env.example .env.local` if it is missing. Every `story-e2e` run in the session needs its own new database, or the old book comes back unchanged: `export DATABASE_URL="file:./.data/<new name>.db" STORAGE_LOCAL_DIR=".data/storage-<new name>"`, then `npx prisma db push --skip-generate && npx tsx prisma/seed.ts`.
4. Check what can run for real, free first:
   - **Writer and checker (Anthropic).** One call that only lists the models, with `STORYSTAR_ANTHROPIC_API_KEY`. If the session is refused (403 is usual), use the GitHub job: copy `tools/story-runs.yml` to `.github/workflows/`, then push a new `next.json` in this folder. Its first step checks the key for free. Results come back on the branch `claude/story-results`, which is never merged and never deleted: it holds the job's count of what was spent. The job has run only with stand-ins so far, so let its first real run be one story with a $1.50 limit.
   - **Painter (Google).** From the session: `NODE_USE_ENV_PROXY=1 IMAGE_PROVIDER=gemini GEMINI_API_KEY=dummy-for-the-proxy`. Prove it with one 1K picture.
   - A whole real book needs both keys in one place (GitHub secret `STORYSTAR_GEMINI_API_KEY`). Without it, take the plans from GitHub and paint the pages from the session.
5. If the writer cannot run anywhere, do everything that is free or only needs the painter, release nothing that changes how words are written, and put "the writer could not be tested" at the top of the report.
6. Never report a stand-in run as real. Reject any result that cost $0. What `providers` must say depends on the run:
   - Words or plans: `story` must not be `mock`. `image` always is, and that is right.
   - Painted pages (`--paint`): `image` must not be `mock`. `story`, `vision` and `moderation` always say `mock` here, and that is right.
   - A whole book: none of the four may be `mock`.
7. A free stand-in run needs all of this in front of the command: `ANTHROPIC_API_KEY= STORYSTAR_ANTHROPIC_API_KEY= GEMINI_API_KEY= OPENAI_API_KEY= STORY_PROVIDER=mock VISION_PROVIDER=mock MODERATION_PROVIDER=mock IMAGE_PROVIDER=mock`. Without it the app uses any real key this session holds, so the try can cost money or stop at the word check.

`next.json`: `{"number": 1, "jobs": [{"id": "moon-plans", "script": "story-e2e", "max": 1.5, "args": ["--story", "telling-the-moon", "--until", "plans"]}]}`. Use a new number each time, one push at a time, at most 6 jobs, and try it free with the stand-ins first (step 7). Watch with `gh api "repos/<owner>/<repo>/actions/runs?per_page=3"`. Artifacts cannot be downloaded from a session, which is why results are committed. Only `story-e2e` can run there. To add a script of your own, make it take `--max` and `--out`, stop at the limit and write `result.json` with `costUsd`, try it with the stand-ins, then add its name in `run.sh`.

`scripts/story-e2e.ts` takes one live story through the app the way its sample book is made, with the made-up family in `lib/samples/people.ts`. It stops at `--until words`, `plans` or `pictures` and at `--max` dollars, and saves `result.json`. To paint chosen pages from a saved plan, with the same drawings of people, places and clothes a real book copies:

`NODE_USE_ENV_PROXY=1 IMAGE_PROVIDER=gemini GEMINI_API_KEY=dummy-for-the-proxy GEMINI_PAGE_SIZE=1K STORY_PROVIDER=mock VISION_PROVIDER=mock MODERATION_PROVIDER=mock npx tsx scripts/story-e2e.ts --story <id> --paint <result.json> --pages 5,9 --times 2 --max 1 --out <folder>`

Git ignores `out/`, `story-lab/` and `.data/`, so put small copies of what was paid for on `claude/story-results` at once, in `paint-<number>/`. Push there only when no GitHub run is going.

`story-e2e` can also do this (its first lines explain every option):

- `--first-pages`: the cover and pages 1 and 2 are made first, as before buying, then the book around them. Use it for the whole book and for second tries, because that is what most parents get. With `--paint` the saved result must have been made with it too, and pages 0 to 2 are then painted the way they are before buying.
- A hidden story works like any other, while parents and the sample list still cannot see it. `--people <json file>` takes another made-up family, in the shape of an entry of `lib/samples/people.ts`.
- `--paint` draws only what the chosen pages show. `--pages 0` is the cover. Each picture's full prompt is in `result.json` under `paintings`.
- `--keep <folder>`: uses the drawings in an earlier run's `--out` folder again for $0, unless what is asked for changed. What each drawing is stands in `drawings.json` there.

`tools/shards.sh` runs the whole test suite in four copies, about 6 minutes. `tools/car-pages.ts` only shows how the car's fixed picture was made. It sends no drawings of the people, so never judge a page with it.

## Step 1. Make the Judges Trustworthy

Do this before spending on stories. Nothing else counts until the judges pass.

**Word judges.** Three fresh helpers, each seeing only the finished words. Each one writes what the child wants, what goes wrong, what is tried, what fixes it and why, and how it ends. Each lists every sentence that made them stop, with the page, marks any break of the owner's rules below, and gives 1 to 10. Save the exact instructions in this folder and use them unchanged from then on.

- They must pass the owner's approved stories in `workshop/small-and-brave/examples/` (The Giant, Telling the Moon, Where Is Big Cup, The Best Seat in the House).
- They must fail most of the weaker drafts in `workshop/small-and-brave/round-6/`.
- If they cannot tell those apart, fix the judges' instructions, not the stories.
- Write down the average they gave the four approved stories. It sets the pass mark and never changes after that.

**Picture judges.** Two fresh helpers, each given one picture, its page's words and its list of yes or no questions. "Cannot tell" counts as no. They must get at least 21 of the 23 tiles in `evidence/` right against `labels.json`. Never show them the answers or say what was changed.

Stop after three versions of either judge: keep the best one, write down how often it was wrong, say so in the report, and go on.

**The app's own check.** Write a small script that runs `checkPage` on the same tiles, add it to `run.sh`, and run it on GitHub (about $0.70). Write down what it misses and what it wrongly fails. If it misses more than 1 wrong seat in 4, fix the check before relying on automatic repaints.

## Step 2. Fix the Causes

Smallest change that works, each with tests, each its own commit. Skip any that the live code already has.

**Words**

The first real run comes before any fix. Keep its words and paint that story's hard pages once: they are true "before" pictures for the report.

- W1. A page plan for each of the 19 stories without one: a line for every page (20, or 24 for `hearthlight` and `kettle-lane`), up to 3 sample pages, up to 4 notes. The session writes these itself, so they are free. Start from the owner's approved words in `workshop/small-and-brave/examples/` where a story has them, and from the finished plan in `workshop/story-maker/phase-1/telling-the-moon-planned.json`. Keep each story's id, title, summary, trait, voice, place in the list, characters, idea and ending. Move plot out of `contentRules`, which are for safety and tone. `tests/story-plan.test.ts` says no story has a plan: change that on purpose.
- W2. Every plan is read by the three word judges before any money is spent on it.
- W3. After the last patch, read the finished words once more, and keep the best draft instead of the latest. If major faults remain, try one more targeted patch, then mark the book for an admin to look at. Do not fail the customer's book.
- W4. Give the later writing steps the story's idea when there is no plan. After the setup step, drop page numbers that no longer match (`lib/books/setup.ts`).
- W5. An editor note for quiet-wisdom, and a rule for the editor never to quote a content rule in a story.
- W6. One free check that the finished words keep the plan: what solves the problem is named by the page that plants it, kept lines are there, the last page matches.
- W7. Let a story set its own number of failed tries, so "one try" stories are not forced into two.

**Pictures**

- P1. First, because it worked best. The Littlest Hat's car. Make the inside of the car a real place again for this story, with one fixed picture that ships with the story. In the `book.set` job (`lib/jobs/handlers/set.ts`), before anything is drawn, copy the shipped file into this book's own `set/` folder in storage and add that copy to `Book.outline.references`. Always one copy per book: redraws and new picture plans delete the files listed there (`dropReferences`), so a shared one would vanish from every book, and a missing one is skipped without a word. `lib/books/car.ts` now takes the car out of the places: change that. Base the picture on `evidence/car-back-seat-reference.jpg`, repainted with the steering wheel on the left, because these stories are American. Page 3, through the open door, needs its own, added the same way, because the app skips a place seen on one page. Pages 4 and 11 to 15 use the back seat.
- P2. The same for other stories: an optional list of fixed pictures in the story file, each for a place or a made-up character, copied into each book as in P1 instead of being painted fresh. Use them for the cover and pages painted before buying too (`openingBook` in `lib/books/opening.ts`), or those will not match the rest. Keep the list on save and copy (`lib/customThemes.ts`, `lib/storyFile.ts`). JPEG or PNG only. Never more references on a page than the code allows.
- P3. For each hard page in a plan, one to three yes or no questions that must be true in the picture ("Is the moon missing from the window?"). The planner sees them, the painter is told them, the check fails the page on "no" or "cannot tell", and a failed page is repainted once by itself. Ask them of the cover and pages painted before buying too. Everything else stays a note.
- P4. Before any painting, one read of the whole picture plan against the words: one moment a page, who is where, what is open, lit, held or counted. One repair.
- P5. Never keep a place drawing that failed its check twice (`drawPlace` in `lib/jobs/handlers/set.ts`; clothes and characters are already dropped). Save a note when the cover fails. Flag a picture whose check could not run: today it counts as ready.
- P6. `best-seat-in-the-house` with an older star: the star is a tiny baby in the story, so the painter and the check need the baby rule too.

**Hard pages.** Write this list yourself from each story's plan, 2 pages a story, 3 for the ones in bold, each with its questions. Commit a story's pages and questions before its first painting. After that they may be added to or made stricter, never dropped or softened. If one was truly wrong, keep it and explain it in the report. Starting points, by file name: **littlest-hat** (car, hats), **best-seat-in-the-house** (baby grows, dog under the high chair), **giant-who-flipped-the-board** (giant's size, flipped board), **hearthlight** (two lanterns lit or dark, dog carries one), **kettle-lane** (up to 14 people, little red car), **telling-the-moon** (no moon once it is missing, row of drawings), **where-is-big-cup** (four cups, then three), **red-rock-loop** (where the child looks, strip beside the rock), `paddock-by-the-brook` (who holds the rope, puddle fills the lane), `breezy-autumn-street` (keys in the narrow gap), `pinecone-pond` (many people, hidden frog), `plumtree-castle` (reflection, empty ladder), `cottage-hens` (count of hens), `misty-woods` (order of treasures), `low-tide-shore` (shadow and sun), `first-big-snow` (walls without a roof), `frosty-winter-evening` (where the basket is), `welcome-little-one`, `wishing-garden`, `sunny-classroom`.

## Step 3. The Loop

For each of the 20 stories, hardest first:

1. Free: file agrees with itself, house rules, plan passes the word judges.
2. Real words and picture plan, one family. Word judges read the words.
3. Read the picture plan against the words. Free, by the session.
4. Paint the hard pages once with `--paint --times 1`. Picture judges answer the questions. Only if every answer is "yes", paint them a second time with `--keep`.
5. Something fails: name the cause (story file, writing step, picture plan, fixed picture, painter, check). Fix the cause that explains the most failures. Change one thing at a time. Run again only what the change touches. A change to how every story is written or painted touches them all: run one that already passed again, and note the commit each story passed on.
6. Three tries, then park the story with what was learned, and go on.

**A story passes when**

- all three word judges retell the same story as its plan, no sentence stops two of them, the average is at most half a point below the mark from Step 1 with none under 7, and no owner's rule is broken
- every question about every hard page is "yes" in both paintings, from both judges
- its free checks pass.

The Littlest Hat's words are approved, so no word judge scores them. It passes on its pictures and its free checks.

A parked story stays live as it was, unless it can show something unsafe for a child. Then set `"hidden": true` and say so first in the report.

Among the 20 made-up families there must be an age 3, an age 7, one with no grown-up, one with a younger child and one with two children. Change a family before its run if one is missing. Run a story again with another family only if money is left. Last, one whole book with everything real.

## Step 4. The Gate for New Stories

One command: `npm run story-gate -- <story id or file> --max-usd 10`. It uses the same judges and marks as above, runs the free parts first, stops at the first failure, never pays twice for a saved result, and writes a receipt beside the story.

1. A new story starts hidden and is shown to parents only with a passing receipt. Two things change for that: `lib/storyFile.ts` takes `hidden` out of the finished file, and the sample and test code cannot find a hidden story (`houseStories`, `storyOf`). Let the gate find it while parents still cannot. The story also needs made-up people in `lib/samples/people.ts`.
2. Free: house rules, plan or approved words required, file agrees with itself, hard pages named with their questions, a card picture on disk.
3. Plan read by the word judges.
4. Real words for three families.
5. Picture plan read against the words. Hard pages painted twice. Card pictures checked.
6. One whole book.

The judges need an AI that can read and look. Inside a coding session the helpers do it. For the command alone, use the app's own reader and check, and only once they agree with the helpers on the 20 stories.

A test fails when a visible story has no passing receipt for its exact current file (`lib/configHash.ts`). Give the 20 live stories receipts that say honestly what passed, and let a story that is parked or not finished yet have a receipt for its live file that says "parked", so the tests still run. Replace it when the story passes. Only the 20 stories live on 2027-01-01 may have a parked one: name them in a fixed list in the test, so a new story can never be parked past the gate. Update `README.md` ("Add a story made in the story maker") and the "Ready for parents" box, which now says ready after checking only names. Publishing a sample with flagged pages must ask the admin first (`lib/samples/publish.ts`).

Rehearse it once with a story you write yourself, kept hidden, on the steps in the README alone: every free part, real words for one family, 2 hard pages, no whole book. Its receipt says what was not run, so it is not a pass and the story cannot be shown.

Say this in the README and the report: a new story costs about $8 to test in full, needs a coding session to run the gate, and the job's cap must be raised by that much once the owner agrees.

## Releases

At most four, and none before stories have passed Step 3. First the stories and fixes that passed so far, then the gate, then the rest. A story's new plan, rules or fixed pictures go live only after that story passed. A change to how every book is written or painted goes live only after five different stories passed with it on.

For each release:

1. Merge live into `claude/story-reliability`.
2. Hold back what has not passed. This branch has every plan on it, because the GitHub job tests only this branch. For each story that has not passed: `git checkout origin/claude/storystar-picture-books-9kaqq8 -- themes/<file>.json`. Switch off any shared change that has not passed with five stories. (`STORY_STEPS` does that: "tested" gives the new steps only to stories with hard pages in their file.) Save this as one commit named "Hold back". Then `git diff --stat origin/claude/storystar-picture-books-9kaqq8 -- themes/` must list only stories that passed, and the hidden rehearsal story.
3. Type check, lint, whole test suite, browser tests, `npx next build`.
4. On an up to date copy of the live branch, `claude/storystar-picture-books-9kaqq8`, run `git merge --no-ff claude/story-reliability` and push that one merge, never forced. That puts it live.
5. Once the site is healthy, `git revert` the "Hold back" commit on `claude/story-reliability` and carry on.

Check the newest deployment with `gh api "repos/<owner>/<repo>/deployments?per_page=1"` and its statuses, then `https://www.storystar-books.com/api/health`. That page only says the website answers. It cannot see the worker that writes and paints books, so release only code that has just made a real story in the GitHub job, and say in the report that no live book could be watched being made. Not healthy in 15 minutes: `git revert -m 1 <that merge>`, push, check again. To release it again later, revert that revert first.

One test in `tests/family-photos-service.test.ts` ("two rounds at once") can fail by timing: run that file alone before believing it.

Each story's change is its own commit, so one story can be undone alone. Make no database changes: keep anything new in the fields the app already stores as free-form data (`Book.outline`, `Page.qaIssues`). A new column also needs a production migration, which the local tests do not check, and without one customers' books stop opening while the health page still says ok. Nothing here touches prices, orders, payments, printing, emails, legal pages, the home page or the site's settings. Books customers already have keep their own copy of the story.

## The Owner's Rules for Stories

- Everything the story leans on is shown early, plainly, with no hint that it matters. One new thing a page.
- Say what happens, not why. No reason in front of an event, no explained joke, no named lesson.
- Keep the secret until its page.
- The child solves it, with good sense or a good heart. Never a grown-up, luck, magic or strength.
- End on something a child can picture that echoes the first page. Never on a vague "it".
- Warm plain words, long and short sentences mixed. Something to smile at every few pages. Never sarcastic about sad feelings. Nobody is laughed at.
- Not every story is about being brave.
- Nothing unsafe or unclean for a child to copy. Newborns are held or lying down. In a car they face backward, buckled, and are never alone.
- Never invent a parent, brother or sister. Every story works without a grown-up, except one marked `needsGrownUp`.
- Nothing from a published book, film or brand, and no real author's name.
- Titles and headings start with a capital and have no comma. No long dashes anywhere.
- The Littlest Hat's words are approved as they are. So are the lines in `workshop/small-and-brave/examples/`, except Lost Foal and Monster Truck.

## The Report

For a reader on a phone who does not code. First what changed for parents, then a table of the 20 stories (passed, parked, hidden or not fully tested) with one plain reason each, then the money spent, then what only the owner can do. Say what was not tested, and which stories passed before the last shared change. Put before and after pictures of the five hardest pages in `workshop/story-reliability/report/`, at most 1 MB in all, and send them. "Before" means painted before the fixes: the first real run and the car tiles in `evidence/`. If a page has no true before, send only the after and say so.

Only the owner can do these: sign in to remake sample books (each about $4.50, outside the $50), starting with The Littlest Hat, and read the new page plans.
