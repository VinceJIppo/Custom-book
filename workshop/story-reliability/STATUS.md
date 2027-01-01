# Status

Read this first, then `PLAYBOOK.md`. Newest decisions are at the bottom of each list.

**Stage:** judges done. Plans and app fixes being written. Run 1 (before any fix) is running on GitHub.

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

## Stories
Nothing tested yet.

## Next
- Merge the helpers' work (words, pictures, story-e2e), judge the plans, run the 20.
