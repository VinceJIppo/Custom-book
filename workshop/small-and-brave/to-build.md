# To Build: Big-hearted Adventures and Its Base Stories

**Status (2026-12-05): built on `claude/voice-workshop`, not yet on the production branch.** The owner asked to merge the recommended changes into the production app. Here is what was done.

**Merge.** Production's latest commits were merged into this branch first. Two conflicts were resolved, keeping production's wording for every voice and the Big-hearted voice's lighter wording.

**Built:**
- The four stories are in `themes/` and registered: three visible, and the dog and baby story hidden.
- Each story can set its own length and a slow opening.
- With no lesson from the parent, the card's trait becomes the lesson.
- The editor sees the story's own rules.
- Character names that share a word (Big Cup, Half Cup) are kept apart, and group names like "the Cup Family" still match.
- The sample and scorecard scripts use each story's own length.
- The judge version is bumped.
- Tests, end-to-end checks and README were updated.

**Review.** An independent review (4 reviewers, each finding checked by 2 skeptics) confirmed 6 findings, all fixed:
- a duplicate-character regression in the name change
- the "Cup Family" group name not matching any cup
- the giant story's "one try" rule clashing with ages 6 to 8
- the scripts' 16-page default (two findings)
- the judge version

**Tests:** the full unit suite passes (659 tests). Type check and lint are clean (two older warnings remain).

**Merged into production (claude/storystar-picture-books-9kaqq8) on 2026-12-05**, together with a fix for the duplicate built-in themes issue (section 8). That issue showed up in testing as 23 story cards instead of 12. Built-in themes now get a fixed id, so two processes syncing at once can't both add one, and a database that already holds duplicates lists each one once.

**2026-12-05, later: the owner made the dog and baby story visible, unchanged.** It is offered with the stories for children (a baby of 1 or older), not in the newborn list, because the baby in it grows to sitting, crawling and throwing, which production's newborn rules forbid. The family dog comes from a pet added to the family; with no dog, the story's first rule has the writer call it only "the dog".

**Since then, production added newborn babies and pets.** That covers part of section 6 (a newborn hero, pets as family members with a kind and photos). The dog and baby story is still hidden. Before showing it, check section 6 against production's newborn rules (production's newborn hero never acts, its newborn stories are a separate list, and the baby in this story grows to crawling), and decide whether it becomes a newborn story or a story for a baby's first year.

**Not built:** the rest of section 6, and the "A The ... story" title page (section 8).

The sections below are the original plan, kept for reference.

---

## 1. Scope

| Story | Theme file (id) | Trait | Make-believe | houseOrder | Ready to ship? |
| --- | --- | --- | --- | --- | --- |
| The Giant Who Flipped the Board | `giant-who-flipped-the-board` | Sportsmanship | 5 | 10 | Yes |
| Telling the Moon | `telling-the-moon` | Gratitude | 1 | 11 | Yes (see decision B) |
| The Best Seat in the House | `best-seat-in-the-house` | Making room | 1 | 12 | **No.** Ships hidden until the app supports a baby hero and a dog co-star (section 6) |
| Where Is Big Cup | `where-is-big-cup` | Problem solving | 1 | 13 | Yes (see decision B) |

**Left out on purpose:**
- Monster Truck Morning (the owner set it aside).
- The Great Forest Race (the owner didn't love it).
- The horse ideas (not chosen).
- Unreviewed outlines.

**Possible fifth story:** The Lost Foal of Red Canyon (`examples/lost-foal-of-red-canyon.md`) is written but not approved yet. If the owner approves it, it needs a theme file like the others. Its planned trait, Courage, is already used by Rescue at the Red Door (`cottage-hens`), and traits must be unique, so it needs another trait (for example "Bravery" or "Steadiness").

---

## 2. Already Done on This Branch (`claude/voice-workshop`)

- **The voice is in the app.** `lib/schemas/voices.ts` has `big-hearted` in `VOICE_IDS`, with the label "Big-hearted adventures", the guide, the sample and the reading levels.
- **Word cap and editor note.** `maxWordsPerPage` (20, 40 and 60 words per page) and `editorNote`, enforced by `proseProblems()` in `lib/schemas/storyText.ts`. Long prose pages are sent back for a redraft in `lib/providers/anthropic/story.ts`.
- **Prompts.** In `lib/providers/anthropic/storyPrompts.ts`, the word cap appears in the reading rule, the editor note is shown to the editor, and voices with a note ask for a reason only where a child needs one. Other voices are unchanged.
- **Tests.** `tests/voices.test.ts` covers the cap and the note. The full suite passed (455 tests) when it was added.

Build on this branch, or merge it first. The stories need the `big-hearted` voice id to exist.

---

## 3. Decisions for the Owner Before Building

**A. The dog and baby story (recommended: ship it hidden).** The app can't make it properly today:
- Children must be at least 1 year old.
- A pet is only an optional extra with a name and a type. It has no looks, no photo and no pronouns, and it can't be required.
- Pictures can't show the hero growing from newborn to crawler.

The draft therefore has `"hidden": true`. It loads and passes the tests but isn't offered to parents. Turn `hidden` off once section 6 is built. The other options are leaving it out entirely, or showing it now and accepting an invented family dog for families without one. The draft's first content rule does that today; delete it if the story is gated on the pet.

**B. Book length and opening pace.**
- Base stories are always made at **16 pages**: `components/SimpleBookForm.tsx` line 82 sends a hidden `length` of 16. The approved stories are 12 pages.
- The app's setup step also asks for the story's disruption **by page 3** in a 16-page book (`setupPrompt` in `storyPrompts.ts`, and `lib/books/setup.ts`). The approved stories open slowly on purpose: the moon goes missing on page 5, and Big Cup is missing on page 4.
- **Option 1: ship as is.** The drafts already say how to use extra pages ("a longer book adds no new place or character", "spends its extra pages on the child's baking"). There's a risk the setup step rushes the opening the owner fought for.
- **Option 2 (recommended): add per-story settings** first (section 5, item 1), so a base story can set its own length (12) and opening length.

**C. The family-word test and the dog's last line.** The base-story test bans family words such as "brother" in story fields, so the dog story's approved line "He was the big brother" can't be written into the theme file. The draft keeps the meaning ("no longer the baby of the family"). The owner can accept that, or ask for a narrow test exemption for that one line.

**D. Theme names are printed in every book.** The title page reads "A {theme name} story starring {child}" (`components/book/BookPage.tsx` line 181). So the new world names leave out "The":
- Board Game Valley
- Telling the Moon
- First Year at Home
- Saturday Kitchen

The existing house themes all start with "The", which prints as "A The Wishing Garden story". That's a separate, existing issue, noted in section 8.

---

## 4. Steps to Add the Ready Stories

1. **Copy the theme files** from `workshop/small-and-brave/to-build/themes/` into `themes/`, keeping the file names: `giant-who-flipped-the-board.json`, `telling-the-moon.json`, `where-is-big-cup.json`, and `best-seat-in-the-house.json` if decision A is "ship hidden". Copy only from `to-build/`. The older copies in `workshop/small-and-brave/themes/` are workshop drafts and fail the app's rules.
2. **Register them** in `themes/index.ts`: add one `import` per file and one entry per file in `BUILT_IN_THEME_FILES` (for example `"giant-who-flipped-the-board.json": giantWhoFlippedTheBoard`). `tests/schemas.test.ts` checks that every JSON file in `themes/` is registered and nothing else is.
3. **Update `tests/base-stories.test.ts`.** The test "are all told in the quiet wisdom voice..." requires every house story to use `quiet-wisdom`, so it will fail. Change it to allow `quiet-wisdom` or `big-hearted`, and add a check that the four new starter ids use `big-hearted`. Keep the summary, trait, title and unique-trait checks as they are.
4. **Update `e2e/book.spec.ts` line 26.** It expects exactly 9 story cards. With the three visible stories there are 12 (13 if the dog story ships visible, 14 with the Lost Foal). Better: check that the expected starter ids are present instead of a count.
5. **Update the docs.** In `README.md`, the "Story voices" section (around lines 244 to 257) should list Big-hearted adventures, and the base-story section should list the new stories. The headers of `scripts/sample-stories.ts` and `scripts/story-lab.ts` should list the new voice.
6. **Optional script updates:**
   - `scripts/story-scorecard.ts` line 42: add `"big-hearted"` to `VOICES` if the scorecard should cover it. This shifts the scorecard's baseline, so note it when comparing scores.
   - `scripts/sample-stories.ts` already uses each starter's own voice, so it needs no change.
7. **Nothing to do for the database or the user interface.** Built-in themes are copied into the database on first use (`syncBuiltInThemes` in `lib/themes.ts`). The story picker (`app/books/new/page.tsx`, `components/SimpleBookForm.tsx`) and the landing page (`components/Landing.tsx`) read the house stories automatically, sorted by `houseOrder`. Each card shows the title, summary, trait pill, make-believe meter and voice label.
8. **Story card pictures** are optional. The picker works without them. To add them, `scripts/theme-samples.ts` draws one picture per story into `public/theme-samples/<starter id>.jpg` (lookup in `lib/themeSamples.ts`). This is a paid image run; ask the owner first.

---

## 5. Recommended App Changes So Books Match the Approved Stories

None of these is needed for the stories to load and work. Each one makes the generated books closer to the hand-written versions the owner approved.

1. **Per-story length and opening.** Add optional `length` (12, 16, ...), `readingLevel` and `openingPages` fields to the starter in `ThemeConfigSchema` (`lib/schemas/theme.ts`). Then:
   - `components/SimpleBookForm.tsx` uses them instead of the hard-coded 16.
   - `lib/books/setup.ts` and `setupPrompt` let the disruption come later when a story asks for a slow opening.
2. **Pass the trait to the writer.** The card's trait (for example Gratitude) never reaches the writer today. Use it as the default lesson when the parent gives none: `options.lesson || child.lesson || starter.trait`.
3. **Give the editor and the art director the story's rules.** `contentRules` reach the planner and writer, but not the editor (`editorPrompt`) or the art director (`artDirectionPrompt`). For example, the moon must be absent from the sky until the last page, and Big Cup must not be pictured in the kitchen once it's missing. Pass the theme's content rules, or a short per-story art note, to both.
4. **A name-matching bug that affects Big Cup.** `lib/books/appearance.ts` ignores "big" and "little" when matching character names (`NAME_FILLERS`, line 39). So "Big Cup" and "Half Cup" (and Big Spoon and Little Spoon) can be treated as the same character, and one look can be copied onto the other. The draft keeps the tool looks plain to limit the damage, but this should be fixed before Big Cup ships, or Big Cup and Little Spoon should be left out of `supportingCast`.

---

## 6. What the Dog and Baby Story Needs Before It Can Be Shown

From the pets reader and the draft's checks, with exact files:

1. **A baby hero.**
   - Allow ages under 1, or a "baby" flag, in `lib/schemas/child.ts` (age is 1 to 12 today).
   - Add a starter flag such as `heroAsBaby: true`, so pictures (`lib/providers/image/prompt.ts`, `lib/books/appearance.ts`) draw the hero as a baby who grows over the book (newborn, sitting, crawling).
2. **Offer it only to families with a dog.** Add a starter flag such as `needsPet: "dog"` in `ThemeConfigSchema`. The picker (`app/books/new/page.tsx`, `components/SimpleBookForm.tsx`) then shows this story only when the child's pet is a dog (or asks for the dog's details), and turns `includePet` on.
3. **The dog's looks and pronouns.**
   - Add a description and/or photo, and pronouns, next to `petName` and `petType` in `lib/schemas/child.ts` and `prisma/schema.prisma`.
   - Pass them to the writer (`describeContext` in `storyPrompts.ts`) and the character guide (`lib/books/appearance.ts`), so the dog looks the same on every page.
4. **The dog as co-lead.** When a story needs a pet, the prompts should let the pet drive the plan (want, try, choice). Today `storyCentersOn` can only name the child or a cast member.
5. **Age gate.** `houseStories` ignores `ageRange`, so every child sees every story. Show this one only to children aged 1 to 4.
6. **Family slots.** A younger sibling can't exist in the baby's first year. Add a starter option to drop the "younger child" slot (`familyPartLabels`, the cast step), and one to turn off the best-friend slot.
7. **Then:** set `"hidden": false`, delete the draft's no-dog fallback rule, update the e2e count, and sample it (section 7).

---

## 7. How to Check It

Run these keyless, so nothing is charged:

```
cd /home/user/Custom-book
git status --short -- lib app components themes tests e2e prisma scripts
npx vitest run tests/base-stories.test.ts tests/schemas.test.ts tests/voices.test.ts tests/back-cover.test.ts
npm run typecheck && npm run lint && npm test
STORY_PROVIDER=mock ANTHROPIC_API_KEY= STORYSTAR_ANTHROPIC_API_KEY= npm run sample-stories -- --stories giant-who-flipped-the-board:giant-who-flipped-the-board,telling-the-moon:telling-the-moon,where-is-big-cup:where-is-big-cup
npm run test:e2e
```

The mock writer is formulaic. It only proves the stories load and flow through the pipeline.

**Brand check:** open the new-book page and the landing page at 390px wide, in both Daytime and Bedtime (`data-theme="bedtime"`), and check the new cards:
- the title and summary fit
- the trait pill and make-believe meter render
- no commas in titles
- titles start with a capital

**Paid samples (ask the owner first).**
- With the stories registered, `npm run sample-stories -- --stories <theme>:<starter>` writes each one exactly as the app does: 16 pages, the story's own voice, plan, write, edit.
- **Cost:** about $0.60 to $0.85 per story with the word cap's redrafts, so about $2.50 for the three ready stories at one age.
- **What to compare:** each result against the approved text in `examples/`, especially the moon story's slow opening and Big Cup's ending.

---

## 8. Risks and Notes

- **Rolling back a story:** set `"hidden": true` in its theme file. Books already made with it keep working. Never change a theme's `id` once it has shipped, because it is the database slug.
- **The "A The ..." title page (existing issue):** all nine existing house themes start with "The", so their title pages read "A The Wishing Garden story". The new stories avoid this. A separate fix could drop a leading "The" in `components/book/BookPage.tsx`.
- **Duplicate theme rows on deploy (existing issue):** `syncBuiltInThemes` looks for a theme and then creates it, and the unique key `[slug, ownerId]` doesn't stop two rows when `ownerId` is empty. Two processes starting at once (web and worker) can insert the same built-in theme twice. Worth a separate fix; adding new themes makes it slightly more likely to show up.
- **Admin "Duplicate":** `duplicateTheme` in `lib/customThemes.ts` copies `houseOrder` too, so a duplicated house story may appear as a second base story. This is an existing issue; it's mentioned because there will now be more house stories to duplicate.
- **Workshop runner:** `workshop/run-samples.ts` and `workshop/small-and-brave/themes/` are workshop-only. They don't need to ship.

---

## 9. Files

- `to-build/themes/giant-who-flipped-the-board.json`: ready.
- `to-build/themes/telling-the-moon.json`: ready.
- `to-build/themes/where-is-big-cup.json`: ready (fix the name-matching bug in section 5, item 4 first, or drop Big Cup and Little Spoon from `supportingCast`).
- `to-build/themes/best-seat-in-the-house.json`: ready to ship hidden; needs section 6 to be shown.
- **Approved texts they are built from:**
  - `examples/giant-who-flipped-the-board.md`
  - `examples/telling-the-moon.md`
  - `examples/best-seat-in-the-house.md`
  - `examples/where-is-big-cup.md`
