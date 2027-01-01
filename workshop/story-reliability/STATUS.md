# Status

Read this first, then `PLAYBOOK.md`. Newest decisions are at the bottom of each list.

**Stage:** run 16. Words have passed for kettle, moon, red rock, paddock, misty woods and pinecone. Set aside after three tries: giant, hearthlight, plumtree, best seat. Picture plans are being read for the passed ones and the Littlest Hat; then their hard pages are painted from the session. Live is untouched so far.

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

No story has passed on its real words and pictures yet.

Changed by the plans, for the report: Hearthlight is now one long night (the sun rises when the Home Lantern is lit). Big Cup's "knife" became "the flat edge of a spatula" (word filter). Best Seat's "He was the big brother" became "the big one" (family-word rule). The Moon's window seat is in the hall. Ranger Fernsby has been the ranger for one week.

## Next
- Word judges on run 6, then the hard pages, then the other stories, up to 6 a run.
- One whole real book with `--first-pages`, the gate's rehearsal with a new hidden story, the releases, the report.
- After any change to a live theme file: `npm run story-receipt -- --refresh`.
