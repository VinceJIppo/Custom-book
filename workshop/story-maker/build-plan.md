# Build Plan: The Admin Story Maker

**Status on 2026-12-23:**
- **Phase 1:** built, and reviewed twice by a fresh reader. Every built-in story's prompts are unchanged. The real test ran twice, for $3.67 in all. The owner chose the outlined story, and the fixes from the first round worked. See the `notes.md` files in `phase-1/results/`. **Phase 1 is done.**
- **Phases 2, 3 and 4:** built on the workshop branch on 2026-12-23, reviewed twice by fresh readers, and tested offline on desktop and phone, in Daytime and Bedtime.
- **The real story, idea to test book:** done on 2026-12-23 and 24, for $2.11 with two rounds of changes and two test books. Every step worked the first time. Fresh readers gave the first book 6 out of 10. After a second round of changes and better instructions, four blind readers all preferred the second book and gave it 7 to 7.5. See `trial/notes.md`.
- **On the live site since 2026-12-31,** for admins only. The two GitHub test runs are finished and removed, so the key they used can be deleted.

## The Short Version

**What it is.** A "Create a story" button beside "Create a theme" on the admin's Themes page. It does inside the app what we did in the voice workshop: describe an idea, pick from three, shape an outline in your own words, save it, and read a test book.

**What it leaves out.** Making new voices, and letting parents use it. Both are left out on purpose, and nothing here makes the parent version harder later.

**The most important finding.** Today the app's writer never sees a page-by-page outline. It gets a 600-character idea, a few short beats and some rules, then plans its own pages. In our last test that kept the main events in order, but your page-level feedback has no way to reach the book. So the first phase teaches the writer to follow an approved outline, and tests it on a real story before any screen is built.

**What it costs to run.** The estimates came from the app's own price table. The real figures are from one story, with one round of changes:

| Step | Estimate | Real cost | Real time |
| --- | --- | --- | --- |
| Three ideas | $0.05 | $0.07 | 1 minute |
| First outline | $0.13 | $0.18 | 2 minutes |
| Each round of changes | $0.11 | $0.10 to $0.16 | 1 to 2 minutes |
| Word checks, all together | $0.12 | $0.01 | seconds |
| One 20-page test book, before any picture is drawn | $1.06 | $0.79 | 5 minutes |
| **Story plus a test book, with one round of changes** | **about $1.47** | **$1.15** | **about 10 minutes** |

With all three rounds, the same story would be about $1.40 to $1.50. Each save opens three more rounds (about $0.30 to $0.50 more), and each extra test book adds about $0.80. Pictures are extra (the same book with pictures is about $5.77) and never start until you approve the words.

The $1.06 is the app's own estimate for a test book. The six 20-page stories written from an outline so far cost $0.54 to $0.97 for the words, so treat $0.80 as a middle figure, not a ceiling.

**The four phases:**

1. **The writer follows an approved outline.** No screens. Tested on one story, Telling the Moon, written three times (about $3.20).
2. **Edit and test a story by hand.** Paste in a 20-page outline we wrote in chat, with some filling in by hand, and make a test book.
3. **The story maker itself.** Ideas, outline, rounds of changes, save.
4. **Hand a story to parents.** A readiness checklist and the finished file.

Phase 1 is a test and changes nothing you can see in the app. From phase 2 on, each phase is useful alone, and we can stop after any of them.

---

## Decisions for You

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | May we spend about $3.20 writing Telling the Moon three times before building screens? | Yes. Everything else depends on the writer following your outline. |
| 2 | May we stretch Telling the Moon from 12 pages to 20 for that test? | Yes. New books are 20 pages. You see and approve the outline before anything is paid for. |
| 3 | How many rounds of changes per story? | Three, plus three fresh ones each time you save. Your approved stories took one to three corrections each. |
| 4 | Which voices can be picked? | Quiet wisdom and Big-hearted adventures. They are the only two in the parents' list today. |
| 5 | How does a finished story reach parents? | Through a reviewed update, as every story has so far. The app prepares the file. No publish button yet. |
| 6 | Can admins see each other's stories? | No, each admin sees only their own. |

---

## What You Will See

**1. Describe.** One box for the idea, a choice of two voices with a sample of each, and a choice of feel: "Surprise me", "Cozy and everyday" or "Big adventure". The feel is there because of the horse stories: the first four ideas were too tame, and nothing had asked.

**2. Pick an idea.** Three cards laid out like the parents' story cards: title, short summary, trait and make-believe meter, plus one line on what makes it fun. "Show new ideas" works twice, with an optional note such as "more adventurous".

**3. Read the outline.**
- Title, summary and trait at the top, then 20 numbered one-line pages.
- Three sample pages in the finished voice: always page 1, the funniest or most tender page, and the last page.
- The parts for family members, and a short "Things to check" list.
- Theo and Mama stand in on screen. The page says so.

You approve what happens on each page. The words are written fresh for each child. The sample pages set the tone, and each one's joke and last line are kept. If a line must stay word for word, say so, and it is kept in the story's notes.

The last page is always sampled for a reason. Your corrections to the moon, Big Cup and dog stories all fell on pages the outline had not shown in full, two of them the last page.

**4. Ask for changes.** One box in your own words, with "2 of 3 changes left". Only the lines that need to change are rewritten, and they are marked. Every other line stays word for word. You can reopen any earlier version for free.

**5. Save this story.** It opens in the theme editor, where you can fix any field by hand. That costs only a small word check (a few cents).

**6. Make a test book.** You pick a child and get the same short form parents use, with this story already chosen. The book stops at the review screen before any picture is paid for. Your planned line shows in small text under each page, so you can see where the book followed it.

**7. Go back to the story.** After reading a test book, "Ask for changes" reopens the outline with three fresh rounds. It starts from the story as it is saved now, so anything you fixed by hand is kept. Books already made keep the old version.

Outlines take a minute or two, so each step runs in the background. You can close the page and come back: stories in progress are listed on the Themes page, and a saved story links back to its outline.

**The rest of this plan is for whoever builds it**, except the Risks section, which is worth your time.

---

## Phase 1: The Writer Follows an Approved Outline

**Why first.** Checked in the code:
- `starter.idea` is used in one place, the first planner (`lib/providers/anthropic/storyPrompts.ts:491`). The beats and rules reach the writer too, but no page plan or approved sample does.
- The opening planner then re-plans every page. It is told to follow "the story idea" but is never sent it (`storyPrompts.ts:550`).
- The editor never sees the page plan (`editorPrompt`, `storyPrompts.ts:738`). In the last workshop test, four of the seven slips we noted came from the editor's own suggested fixes (giant pages 1 and 7, moon page 6, dog page 3).

**The new field.** One optional `plan` on a starter in `ThemeConfigSchema` (`lib/schemas/theme.ts:76`):
- `pages`: one line per story page, up to 200 characters each. That is 20 lines for a new book.
- `samples`: up to 3, each a page number and up to 400 characters.
- `notes`: up to 4 lines of 160 characters, for what must not be told early, which failed try can be dropped for little ones, and any line to keep word for word.

It must be in the schema, because unknown fields are silently removed. It must be optional, because every existing book's saved copy is read with the same schema (`lib/books/context.ts:14`). New books pick it up on their own, since a book copies the whole theme (`lib/books/service.ts:235`).

**The slow opening.** A story with a plan also sets the starter's existing `openingPages` (2 to 8) to the page where the child decides. Without it, a 20-page book is told to bring the trouble by page 4 and the decision on page 5, whatever the outline says (`lib/books/setup.ts:21`, `storyPrompts.ts:557`).

**No invented family.** Plan lines say "the child" and "a grown-up". Samples use `{child}` and `{grownup}`, which code fills in with the real family, or "a grown-up" when none was added. No stand-in name can reach a book. He, she, his and her in a sample or a kept line are stand-ins too: the prompts say the real child's own words always win.

**Changes:**

| File | Change |
| --- | --- |
| `lib/schemas/theme.ts` | Add the optional `plan`. Nothing else gets stricter. |
| `lib/providers/anthropic/storyPrompts.ts` | One helper, `approvedPlan(ctx)`, that returns nothing when there is no plan, or when its number of lines differs from the book's pages. Use it in `outlinePrompt`, `setupPrompt`, `manuscriptPrompt`, `fullRewritePrompt`, `rewritePrompt` and `editorPrompt`. `rewritePrompt` matters most: it makes the last change to most books, and its line that lets the writer change the plan (`storyPrompts.ts:855`) must not apply to an approved one. Never use it in `blindReadPrompt`: that reader must not know the plan. |
| `scripts/sample-stories.ts` | An option to read a story from a file, so the plan can be tested before any screen exists. |

**What wins when they disagree:** a parent's rewrite note first, then the plan, then the idea. The child's age decides how simply a planned page is told, never whether it happens. The number of failed tries still follows the page budget: extra ones are merged, and nothing is added to reach the number. The editor is told never to ask for a change that undoes the plan or gives its secret away early.

**The real test (needs the owner's OK).** First we write the 20-page outline of Telling the Moon in chat, with three sample pages and the notes, at no cost to the app. The owner corrects and approves it. Then three stories at about $1.06 each: age 5 as the app writes it today, age 5 with the outline, and age 3 with the outline. The age 3 story stars a girl, to check that "his" in a sample does not leak into her book.

**Done when:**
- A test shows the prompts for every built-in story are unchanged, word for word.
- In the real runs the planned pages arrive in order with nothing important missing. At age 3, only the optional try may go.
- The owner prefers the age 5 version with the outline. **If not, stop and fix this before building screens.**

---

## Phase 2: Edit and Test a Story by Hand

No new AI step. After this phase you can copy a story, paste in an outline from a chat like this one, and test it. For a brand new story you also replace the copied setting, characters, beats, rules and family parts by hand, and write "the child" and "a grown-up" instead of Theo and Mama. Phase 3 does all of that for you.

**Changes:**

| File | Change |
| --- | --- |
| `lib/schemas/storyRules.ts` (new) | One plain function, `storyProblems(config, others)`, that returns sentences such as "Gratitude is already used by Telling the Moon". It holds the house rules that live only in tests today (`tests/base-stories.test.ts:47-104`): clean title, summary, one unused trait, no invented family, all four family parts, house art style, unused character names. The tests then call it too, so there is one set of rules. |
| `lib/customThemes.ts` | Check the story's own words. Today the word check skips the title, summary, idea and family parts (`themeCheckText`, line 104). Split the text into pieces, because one check refuses more than 8,000 characters (`lib/providers/anthropic/moderation.ts:20`). On save, merge new story fields onto the stored ones so nothing is lost. |
| `components/ThemeForms.tsx`, `app/actions.ts` | Three new sections: Story (with `openingPages`), Family parts and Page plan. A page plan that isn't 20 lines is refused with a plain message. Also show every character and color a theme has, up to 6 of each. Today the editor keeps only 4 and silently drops the rest on save, a bug that would hit a copy of Pinecone Pond. Never save a color nobody picked: an unused color box saves as white. |
| `app/themes/[id]/page.tsx` | A "Make test book" button, only for stories a child stars in. |
| `app/books/new/page.tsx` | Accept `?story=` for admins only, and show the parents' short form with that one story in it. Keep `story` in the "Whose book is it?" links, which drop it today, and list only children who can star in it. |
| `components/BookWizard.tsx` | In All options, picking a story also sets its voice and length. Today it stays on rhyming verse at 20 pages (lines 50 and 51), so a test of the moon story would come out in rhyme. |
| `app/books/[id]/page.tsx`, `components/StoryReview.tsx` | For admins, show the planned line under each page. |

**Done when:**
- A copy of Pinecone Pond (6 characters, 5 colors) saves with nothing lost and nothing added.
- Its test book opens in the right voice without touching a setting.
- A protected name typed into a summary, plan line or family part is refused.
- The base-story tests give the same results through the shared rules.

---

## Phase 3: The Story Maker

**One new table, `StoryProject`.** One row per story in progress: the idea, voice, feel, idea cards, every outline version with its note, rounds used, the current job, and the saved theme once there is one. Each version holds the complete story file, so what you approve is exactly what is saved. "Ask for changes" on a saved story first copies the theme as it stands into a new version, so hand edits are never overwritten. If the theme was deleted, saving makes a new one.

Why a table and not a draft theme: the notes and versions must outlive Save, or there is no way to ask for changes after reading a test book. The name `StoryDraft` is avoided because `docs/feedback-plan.md` plans it for something else.

**One new background job, `story.draft`,** with two steps (ideas and outline). A page answer is cut off at 90 seconds (`lib/visitorWait.ts:40`) and the app's own planning steps took 94 to 148 seconds in our last test, so these cannot run while you wait on the page.

**The new AI calls:**

| Call | Answers with | Checked by code before you see it |
| --- | --- | --- |
| `suggestStories` | Three cards, each with a hidden two- or three-sentence plot | Three different titles and traits, none already used, no family words, no protected names |
| `planStory` (first outline) | 20 lines, three samples, notes, things to check and the full story file | The story schema, pages 1 to 20 in order, page 1 and page 20 sampled, all four family parts, no stand-in names, the trouble placed before the hero decides |
| `planStory` (a round of changes) | Only the lines that change, and one line on what changed | Code merges them and keeps every other line word for word. An answer that changes nothing is sent back. |

Code, not the model, sets the voice, the art style, the id and `openingPages`.

**What the prompts must ask for.** These came from the owner's corrections. The Big-hearted voice guide already covers two of them (never sarcastic, not always brave), but the new prompts must state them all:
- **Nothing unsafe or unsanitary.** Check each moment with food, water, animals, heat, roads or a child alone. (The bathwater and the muffin in a towel.)
- **Never sarcastic** about a character's feelings. (The dog under the high chair.)
- **Keep the secret.** Say what the reader must not learn early, and on which page they learn it. (The moon getting thinner.)
- **End well.** The book never ends on a vague "it". Code checks this too.
- **Stakes only when asked.** "Big adventure" needs a mission, a clock and one tense moment. Cozy stories must not be given one.
- **Not always about bravery, and at most one of three ideas with a big creature.** This overrides the Big-hearted guide's line that most stories have one (`lib/schemas/voices.ts:160`).
- **If you ask for a relative** ("add a big brother"), it becomes a family part, and the "what changed" line says so.

**Money and safety.** Admins skip the app's credit and daily money limits, so these must be enforced on the server:
- Three rounds, three sets of ideas and three first outlines per story (picking a different card makes a new first outline). Anything past a limit is refused before anything is paid.
- A round counts only when a new version arrives. A refused note or a failed job uses none.
- An answer is saved once. If a job restarts after saving, it does not pay again.
- The app's usual cost ceiling per job: about $0.52, and about $0.87 at the very worst. Both assume a usual cost of $0.17 in `jobEstimate`, and 32,000 tokens out and 15,000 in for the new calls. If those change, work both out again.
- Every new page and action refuses anyone but an admin before any check or spending.

**Changes:**

| File | Change |
| --- | --- |
| `prisma/schema.prisma`, `prisma/postgres/schema.prisma`, one new migration | `StoryProject` and its link from `User`. Only adds, never alters. |
| `lib/schemas/storyMaker.ts` (new) | Shapes for cards and versions, and the limits as named constants. |
| `lib/storyMaker.ts` (new) | Start, more ideas, plan, ask for changes, save, try again, delete. Follow the order in `rewriteWholeStory` (`lib/books/review.ts:61`): admin check, money lock, free checks, paid check, then save and queue together. |
| `lib/jobs/handlers/storyDraft.ts` (new) | One handler for both steps, wrapped like `outlineHandler`. |
| `lib/jobs/queue.ts`, `lib/jobs/handlers/index.ts`, `lib/jobs/aiJobs.ts`, `lib/jobs/runner.ts`, `lib/credits/hold.ts` | Register the new job in every list. **Watch out:** a job type missing from `jobCeilingUsd` (`lib/credits/hold.ts`) gets no cost ceiling and no error. `onJobGaveUp` (`lib/jobs/runner.ts`) also does nothing for a type it doesn't know, so the story page reads its state from the job itself and shows "Try again" when the job has failed. |
| `lib/providers/story/types.ts`, `lib/providers/anthropic/story.ts`, `storyPrompts.ts`, `limits.ts`, `lib/providers/story/mock.ts` | The two new calls, with offline versions for tests. |
| `lib/watch/stamps.ts` | Lets the page update itself while a step runs. |
| `app/themes/page.tsx`, `app/themes/stories/new/page.tsx` (new), `app/themes/stories/[id]/page.tsx` (new), `components/StoryMaker.tsx` (new) | The screens, with the list of stories in progress and the links back from a saved story. Kept under `app/themes`, because a test expects every folder in `app/admin` to be in the admin menu. |
| `lib/accounts/deleteAccount.ts`, `app/credits/page.tsx` | Delete story projects with the account, and label the spending. |

**Brand rules for the screens** (`storystar-brand/BRAND.md`, `CLAUDE.md`): one persimmon button per page, so "Create a story" on the Themes page is the secondary button. No commas in headings. Works at 390px, in Daytime and Bedtime.

**Done when:**
- The whole flow works offline, on desktop and at 390px, in Daytime and Bedtime.
- A reload, a restart, a double click and a failed save each end with one saved answer at most.
- Edit page 6 by hand, ask for a change to page 9, save, and page 6 still has the hand edit.
- With the owner's OK, one real story goes from idea to a test book before pictures for about $1.69, and the real costs and times replace the estimates here.

---

## Phase 4: Hand a Story to Parents

A saved story never reaches parents by itself. Three things already guarantee that, and all stay: the parents' list skips custom themes (`houseStories`, `lib/schemas/theme.ts:236`), saving removes any list position, and the homepage reads only the built-in files.

**What this phase adds:** a "Ready for parents" checklist on a saved story, showing any house rule it still breaks, and the finished file to copy.

**The steps, done in a session like this one or by a developer:**
1. Save the file as `themes/<id>.json` and register it in `themes/index.ts`.
2. Give it a list position. The four original stories stay last. The limit is 20, which leaves room for about 4 more children's stories before it must be raised.
3. Update the pinned lists in `tests/base-stories.test.ts` and the story count in `e2e/book.spec.ts`.
4. Paint its three sample pictures (about $0.09).
5. Test, review and deploy.

**Why not a publish button.** It would change the listing, the homepage, picture storage, account deletion and who may edit a live story, and an unreviewed edit would reach new books at once. That is a lot for a few stories a year. The checklist is the same check a button would need, so nothing is wasted if you want one later.

**Done when:** a story with nothing left on its checklist also passes the base-story tests once its file is added.

---

## Tests That Matter Most

- **Existing books do not change.** Without a plan, every built-in story's prompts are the same word for word.
- **Admins only.** A parent is refused on every new page and action before any check or spending.
- **Limits.** Three rounds work and the fourth is refused before anything is paid. The same goes for sets of ideas and first outlines.
- **No drift.** After a change to page 6, every line the answer did not touch is identical.
- **Nothing is paid twice.** Two clicks make one job, and a job that runs again after saving makes no new call.
- **The silent lists.** The new job has a cost ceiling, an estimate and a label.
- **No leaks.** An admin's story never appears in the parents' list or on the homepage.
- **End to end.** Idea, card, outline, one change, save and test book, on desktop and at 390px.

---

## Risks

- **The outline could make books stiff.** That is why phase 1 is a real test with a stop point.
- **A test book follows the outline's events, not its exact words,** except a line you asked to keep. Every book is written fresh for each child. The screen should say so.
- **First outlines may be weaker than the ones we made in chat.** If the first two disappoint, try a larger model for this one step before changing the design. It would roughly double these small costs.
- **Only you can judge whether a story is fun.** The checks catch rules, not taste. If senseless or unsafe moments keep slipping into outlines, add an AI first-time listener before you see them (about $0.04 a round).
- **Two things are not in the phase 1 test.** Ages 6 to 8 always get two failed tries, while ages 4 and 5 get one or two, so check one book at age 7 before a story goes to parents. Quiet wisdom isn't tested either, so check one book in that voice too.
- **A lesson saved on a child's profile replaces the story's trait.** Use a child with no saved lesson for test books.
- **Test books count toward the limit of 10 books a day,** admins included.
- **Not checked yet:** the real size and speed of the new AI calls, and whether the live site uses a different writing model from the default. The costs above depend on both.

---

## Left Out on Purpose

- New voices, and any parent access.
- A publish button.
- Stories starring newborns, pets or grandparents. Pet and grandparent copies can't be made into a book today, and a newborn's book is planned differently.
- Books of other lengths than 20 pages.
- Adding outlines to stories parents already have. Worth its own test if phase 1 goes well.
- A paid AI comparison of the outline and the book. The planned line under each page does most of that for free.

**Found along the way (separate small fix):** if a book is started with a story id that doesn't match its theme, the app silently writes a different story instead of refusing (`lib/books/service.ts`).
