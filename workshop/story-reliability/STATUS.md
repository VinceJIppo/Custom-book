# Status

Read this first, then `PLAYBOOK.md`. Newest decisions are at the bottom of each list.

**Stage:** paid work is finished: $46.90 of the $47 stop ($50 limit). Two stories passed everything: The Littlest Hat and The Rescue at the Red Door. Release 1 went live at 361cf58 on 2027-01-01 at 11:50 UTC and the site is healthy (1 of 4 releases used). The job is finished; the report is in `report/`. The 18 others are held back on live and worked on here only.

## Keys
- Writer (Anthropic): the session's key is refused (401). Use the GitHub job.
- Painter (Google): works from the session.

## The Judges
- **Word judges** (`judges/word-judge.md`, version 2, run with `judges/judge-words.js`). Three readers, neutral names, never two versions of one story with the same reader.
  - Approved: Big Cup 9.17, Giant 8.67, Moon 9.33, Best Seat 8.83. **Average 9.0. This is fixed.** No sentence stopped two readers and no rule was marked.
  - Weaker drafts (round 6): Big Cup 7.83, Giant 7.0, Moon 8.33, Best Seat 6.33. All four fail.
  - **Pass mark: average 8.5 or more, none under 7, no sentence that stops two readers, no rule broken.** A rule counts as broken when two readers mark it, or one marks it and it is plainly true on a second look.
  - Version 1 marked the approved Giant's sled ride as unsafe, so make-believe was taken out of that rule.
- **Picture judges** (`judges/picture-judge.md`, version 1, `judges/judge-pictures.js`): both got 23 of 23 car tiles right.

## Decisions
- Live was already merged in at the start (f73f9f4).
- The car's back seat picture is the proven reference mirrored: wheel on the left, free. The open door was painted once ($0.037).
- New story fields: `plan.mustSay`, `hardPages` (page 0 is the cover), `tries`, `fixedPictures`. Free checks in `lib/schemas/planRules.ts`.
- Hugo (One Treasure) becomes the three-year-old every test round needs.

- The app's own picture check: a hard page's questions are asked in a call of their own. Asked for its steps, the AI service declined the request (run 3), so it is asked for a short reason.
- The baby's car seat: run 2 (old rule) passed 1 of 15 right seats. Run 4 ("faces opposite ways") caught 2 of 8 wrong ones. Run 5 ("Do the baby's feet point away from the front seats of the car?") caught 7 of 8 and passed 14 of 15, so that is now the only car question (`lib/books/car.ts`). The picture judges stay the real mark.
- When the admin changes a page's plan line, that page's questions and must-say words go.

## Stories
Page plans (average of three readers, mark 8.5): best seat 9.0, breezy 9.0, hens 9.0, snow 9.0, frosty 9.0, giant 8.67, hearthlight 9.0, kettle 8.83, low tide 8.83, misty 9.17, paddock 9.0, pinecone 9.0, plumtree 9.0, red rock 9.17, sunny 9.0, moon 8.67, welcome 8.83, big cup 9.0, wishing 8.83. The Littlest Hat has approved words.

**Where each story stands:** `passed/` has the two that passed, `owner-approved.json` the eight the owner put live with small picture faults left, and `park.json` the plain reason for each of the other ten. `tools/receipts.sh` writes all 20 receipts from them.

Changed by the plans, for the report: Hearthlight is now one long night (the sun rises when the Home Lantern is lit). Big Cup's "knife" became "the flat edge of a spatula" (word filter). Best Seat's "He was the big brother" became "the big one" (family-word rule). The Moon's window seat is in the hall. Ranger Fernsby has been the ranger for one week.

## Runs 17 to 21, and What They Settled
- Run 17: more words and plans. Run 18 was a mistake: the hard pages were painted by the practice painter and its new words were thrown away (about $2.90, nothing tested).
- Run 19: four saved plans read and mended, words mended. A hard page may now say how to draw it (`show`), which fixed several pages. A place the painter drew wrong (the gap between two houses) was fixed at once by a fixed picture.
- Run 20: the finished last read on four passed stories. It left two alone. In the other two it changed nine sentences and made two pages worse: half a quotation was left behind, and a small plot change. Code now refuses a mend that breaks a quotation.
- Run 21: the picture plans of three stories were read and mended a third time. Real faults are left on ordinary pages, so those three are set aside.
- **Only two stories passed, so no shared change may go to every book.** `STORY_STEPS` is "tested": the new writing and painting steps are used only for a story whose file has hard pages, which on the live site are the ones that passed (`lib/books/newSteps.ts`). Every instruction of the other stories was compared with the live site's, for 20 stories, 3 ages and 4 kinds of star: nothing differs except the baby's car seat in The Littlest Hat. The live site's own tests were run on the new code too.
- Money shares now: job $38.60, session $8.40.

- Run 22, asked for by the owner: the red door written once each way and judged blind. New 8.25, old 7.25, and 6 of 6 readers chose the new one. Written in one go it still misses the usual mark (`compare/RESULT.md`). Total spent: $48.17.

## Release 2 (2 of 4 used)
- 3ca9268, 2027-01-01 20:36 UTC: one fix in `lib/books/lastRead.ts` and its test. A mend can no longer leave the same six words said twice. Live and healthy after it: the site's pages answer, the worker started.
- Before it, the "Voice and stories workshop" session put eight more stories live (3548fdd), which it recorded as approved by the owner. They were kept. Ten live stories now use the last read.
- Tests on that exact version: 3,235 unit tests passed, types, lint and build clean. The browser tests did not all pass in one go on this computer. The first run ran out of memory (run them six files at a time). In the second, six failed: four passed when run alone. The delete test needed a fresh test database (531 old test children made the home page take over 5 seconds), and then passed 10 of 10. Its neighbour failed 1 of 10 because the test opens the "Delete this book" section before the page's code is ready. The print test had a longer wait here (about 149 seconds against a limit of 150). None of these was changed in the repository.

## Next
- Start no more paid work: the money is spent ($48.17).
- Any later release: hold back the ten set aside (`git checkout origin/<live> -- themes/<file>.json`, then `tools/receipts.sh`), test, merge, check the site, then undo the hold on this branch.
- To go on later: about $1 to $2 a story for the ones set aside. Once five have passed, `STORY_STEPS` can become "all".
- After any change to a live theme file: `npm run story-receipt -- --refresh`.
