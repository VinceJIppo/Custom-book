# Build Plan: The Admin Story Maker

**Status:** a plan only. Nothing is built. Written 2026-12-22 against the production code of that day.

## The Short Version

**What it is.** A "Create a story" button beside "Create a theme" on the admin's Themes page. It does inside the app what we did in the voice workshop: describe an idea, pick from three, shape an outline in your own words, save it, and read a test book.

**What it leaves out.** Making new voices, and letting parents use it. Both are left out on purpose, and nothing here makes the parent version harder later.

**The most important finding.** Today the app's writer never sees an approved outline. It gets one 600-character idea and plans its own pages from it. If we only built the screens, your rounds of feedback would shape an outline the finished book then ignores. So the first phase teaches the writer to follow an approved outline, and proves it on real books before any screen is built.

**What it costs to run** (estimates, from the app's own price table):

| Step | Usual cost |
| --- | --- |
| Three ideas | $0.05 |
| First outline | $0.13 |
| Three rounds of changes | $0.33 |
| Word checks | $0.12 |
| **One finished story** | **about $0.63** |
| Words of one 20-page test book | $1.06 |
| **Story plus the words of a test book** | **about $1.69** |

The story part cannot run much past $0.82, because the number of rounds is limited. Pictures are extra (the same book with pictures is about $5.77) and never start until you approve the words.

**The four phases:**

1. **The writer follows an approved outline.** No screens. Proved with three real test stories (about $3.20).
2. **Edit and test a story by hand.** Already useful: paste in an outline we wrote in chat and make a test book.
3. **The story maker itself.** Ideas, outline, rounds of changes, save.
4. **Hand a story to parents.** A readiness checklist and the finished file.

Each phase is useful alone, and we can stop after any of them.

---

## Decisions for You

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | May we spend about $3.20 on three real test stories before building screens? | Yes. Everything else depends on the writer following your outline. |
| 2 | Will you approve one 20-page outline of Telling the Moon first? | Yes. Your approved stories are all 12 pages, and new books are 20. |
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

The last page is always sampled for a reason. Your corrections to the moon, Big Cup and dog stories all fell on pages the outline had not shown in full, two of them the last page.

**4. Ask for changes.** One box in your own words, with "2 of 3 changes left". Only the lines that need to change are rewritten, and they are marked. Every other line stays word for word. You can reopen any earlier version for free.

**5. Save this story.** It opens in the theme editor, where you can fix any field by hand for free.

**6. Make a test book.** You pick a child and get the same short form parents use, with this story already chosen. The book stops at the review screen before any picture is paid for. Your planned line shows in small text under each page, so you can see where the book followed it.

**7. Go back to the story.** After reading a test book, "Ask for changes" reopens the outline with three fresh rounds. Books already made keep the old version.

Outlines take a minute or two, so each step runs in the background. You can close the page and come back.

---

## Phase 1: The Writer Follows an Approved Outline

**Why first.** Checked in the code:
- `starter.idea` is used in one place, the first planner (`lib/providers/anthropic/storyPrompts.ts:491`).
- The opening planner then re-plans every page. It is told to follow "the story idea" but is never sent it (`storyPrompts.ts:550`).
- The editor never sees the page plan (`editorPrompt`, `storyPrompts.ts:738`). In the last workshop test, two of the slips from your approved text came from the editor's own suggested fixes.

**The new field.** One optional `plan` on a starter in `ThemeConfigSchema` (`lib/schemas/theme.ts:76`):
- `pages`: 12 to 24 lines, up to 160 characters each.
- `samples`: up to 3, each a page number and up to 400 characters.
- `notes`: up to 4 lines of 160 characters, for what must not be told early, which failed try can be dropped for little ones, and any line to keep word for word.

It must be in the schema, because unknown fields are silently removed. It must be optional, because every existing book's saved copy is read with the same schema (`lib/books/context.ts:14`). New books pick it up on their own, since a book copies the whole theme (`lib/books/service.ts:235`).

**No invented family.** Plan lines say "the child" and "a grown-up". Samples use `{child}` and `{grownup}`, which code fills in with the real family, or "a grown-up" when none was added. No stand-in name can reach a book.

**Changes:**

| File | Change |
| --- | --- |
| `lib/schemas/theme.ts` | Add the optional `plan`. Nothing else gets stricter. |
| `lib/providers/anthropic/storyPrompts.ts` | One helper, `approvedPlan(ctx)`, that returns nothing when there is no plan. Use it in `outlinePrompt`, `setupPrompt`, `manuscriptPrompt`, `fullRewritePrompt` and `editorPrompt`. Never in `blindReadPrompt`: that reader must not know the plan. |
| `scripts/sample-stories.ts` | An option to read a story from a file, so the plan can be tested before any screen exists. |

**What wins when they disagree:** the page budget and the child's age first, then a parent's rewrite note, then the plan, then the idea. The editor is told never to ask for a change that undoes the plan or gives its secret away early.

**The real test (needs your OK).** You approve a 20-line outline of Telling the Moon. Then three stories at about $1.06 each: age 5 as the app writes it today, age 5 with the outline, and age 3 with the outline.

**Done when:**
- A test shows the prompts for every built-in story are unchanged, word for word.
- In the real runs the planned pages arrive in order with nothing important missing. At age 3, only the optional try may go.
- You prefer the age 5 version with the outline. **If you don't, we stop and fix this before building screens.**

---

## Phase 2: Edit and Test a Story by Hand

No new AI step. You could already copy a story, paste in an outline from a chat like this one, and test it.

**Changes:**

| File | Change |
| --- | --- |
| `lib/schemas/storyRules.ts` (new) | One plain function, `storyProblems(config, others)`, that returns sentences such as "Gratitude is already used by Telling the Moon". It holds the house rules that live only in tests today (`tests/base-stories.test.ts:47-104`): clean title, summary, one unused trait, no invented family, all four family parts, house art style, unused character names. The tests then call it too, so there is one set of rules. |
| `lib/customThemes.ts` | Check the story's own words. Today the word check skips the title, summary, idea and family parts (`themeCheckText`, line 104). Split the text into pieces, because one check refuses more than 8,000 characters (`lib/providers/anthropic/moderation.ts:20`). On save, merge new story fields onto the stored ones so nothing is lost. |
| `components/ThemeForms.tsx`, `app/actions.ts` | Three new sections: Story, Family parts and Page plan. Also show all 6 characters and 6 colors. Today the editor keeps only 4 of each and silently drops the rest on save, a bug that would hit a copy of Pinecone Pond. |
| `app/themes/[id]/page.tsx` | A "Make test book" button. |
| `app/books/new/page.tsx` | Accept `?story=` for admins only, and show the parents' short form with that one story in it. |
| `components/BookWizard.tsx` | In All options, picking a story also sets its voice and length. Today it stays on rhyming verse at 20 pages (lines 50 and 51), so a test of the moon story would come out in rhyme. |
| `app/books/[id]/page.tsx`, `components/StoryReview.tsx` | For admins, show the planned line under each page. |

**Done when:**
- A copy of Pinecone Pond (6 characters, 5 colors) saves with nothing lost.
- Its test book opens in the right voice without touching a setting.
- A protected name typed into a summary, plan line or family part is refused.
- The base-story tests give the same results through the shared rules.

---

## Phase 3: The Story Maker

**One new table, `StoryProject`.** One row per story in progress: the idea, voice, feel, idea cards, every outline version with its note, rounds used, the current job, and the saved theme once there is one. Each version holds the complete story file, so what you approve is exactly what is saved.

Why a table and not a draft theme: the notes and versions must outlive Save, or there is no way to ask for changes after reading a test book. The name `StoryDraft` is avoided because `docs/feedback-plan.md` plans it for something else.

**One new background job, `story.draft`,** with two steps (ideas and outline). A page answer is cut off at 90 seconds (`lib/visitorWait.ts:40`) and the app's own planning steps took 94 to 148 seconds in our last test, so these cannot run while you wait on the page.

**The new AI calls:**

| Call | Answers with | Checked by code before you see it |
| --- | --- | --- |
| `suggestStories` | Three cards, each with a hidden two- or three-sentence plot | Three different titles and traits, none already used, no family words, no protected names |
| `planStory` (first outline) | 20 lines, three samples, notes, things to check and the full story file | The story schema, pages 1 to 20 in order, page 1 and page 20 sampled, all four family parts, no stand-in names, the trouble placed before the hero decides |
| `planStory` (a round of changes) | Only the lines that change, and one line on what changed | Code merges them and keeps every other line word for word. An answer that changes nothing is sent back. |

Code, not the model, sets the voice, the art style and the id.

**What the prompts must ask for.** These came from your corrections, and nothing in the app asks for them today:
- **Nothing unsafe or unsanitary.** Check each moment with food, water, animals, heat, roads or a child alone. (The bathwater and the muffin in a towel.)
- **Never sarcastic** about a character's feelings. (The dog under the high chair.)
- **Keep the secret.** Say what the reader must not learn early, and on which page they learn it. (The moon getting thinner.)
- **End well.** The book never ends on a vague "it". Code checks this too.
- **Stakes only when asked.** "Big adventure" needs a mission, a clock and one tense moment. Cozy stories must not be given one.
- **Not always about bravery, and at most one of three ideas with a big creature.**
- **If you ask for a relative** ("add a big brother"), it becomes a family part, and the "what changed" line says so.

**Money and safety.** Admins skip the app's credit and daily money limits, so these must be enforced on the server:
- Three rounds, and three sets of ideas. A fourth round is refused before anything is paid.
- A round counts only when a new version arrives. A refused note or a failed job uses none.
- An answer is saved once. If a job restarts after saving, it does not pay again.
- The app's usual cost ceiling per job: about $0.52, and about $0.87 at the very worst.
- Every new page and action refuses anyone but an admin before any check or spending.

**Changes:**

| File | Change |
| --- | --- |
| `prisma/schema.prisma`, `prisma/postgres/schema.prisma`, one new migration | `StoryProject` and its link from `User`. Only adds, never alters. |
| `lib/schemas/storyMaker.ts` (new) | Shapes for cards and versions, and the limits as named constants. |
| `lib/storyMaker.ts` (new) | Start, more ideas, plan, ask for changes, save, try again, delete. Follow the order in `rewriteWholeStory` (`lib/books/review.ts:61`): admin check, money lock, free checks, paid check, then save and queue together. |
| `lib/jobs/handlers/storyDraft.ts` (new) | One handler for both steps, wrapped like `outlineHandler`. |
| `lib/jobs/queue.ts`, `lib/jobs/handlers/index.ts`, `lib/jobs/aiJobs.ts`, `lib/jobs/runner.ts`, `lib/credits/hold.ts` | Register the new job in every list. **Watch out:** a job type missing from `jobCeilingUsd` (`lib/credits/hold.ts`) gets no cost ceiling and no error. |
| `lib/providers/story/types.ts`, `lib/providers/anthropic/story.ts`, `storyPrompts.ts`, `limits.ts`, `lib/providers/story/mock.ts` | The two new calls, with offline versions for tests. |
| `lib/watch/stamps.ts` | Lets the page update itself while a step runs. |
| `app/themes/page.tsx`, `app/themes/stories/new/page.tsx` (new), `app/themes/stories/[id]/page.tsx` (new), `components/StoryMaker.tsx` (new) | The screens. Kept under `app/themes`, because a test expects every folder in `app/admin` to be in the admin menu. |
| `lib/accounts/deleteAccount.ts`, `app/credits/page.tsx` | Delete story projects with the account, and label the spending. |

**Brand rules for the screens** (`storystar-brand/BRAND.md`, `CLAUDE.md`): one persimmon button per page, so "Create a story" on the Themes page is the secondary button. No commas in headings. Works at 390px, in Daytime and Bedtime.

**Done when:**
- The whole flow works offline, on desktop and at 390px, in Daytime and Bedtime.
- A reload, a restart, a double click and a failed save each end with one saved answer at most.
- With your OK, one real story goes from idea to test-book words for about $1.69, and the real costs and times replace the estimates here.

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
- **Rounds.** Three work. The fourth is refused before anything is paid.
- **No drift.** After a change to page 6, every line the answer did not touch is identical.
- **Nothing is paid twice.** Two clicks make one job, and a job that runs again after saving makes no new call.
- **The silent lists.** The new job has a cost ceiling, an estimate and a label.
- **No leaks.** An admin's story never appears in the parents' list or on the homepage.
- **End to end.** Idea, card, outline, one change, save and test book, on desktop and at 390px.

---

## Risks

- **The outline could make books stiff.** That is why phase 1 is a real test with a stop point.
- **A test book follows the outline's events, not its exact words.** Every book is written fresh for each child. The screen should say so.
- **First outlines may be weaker than the ones we made in chat.** If the first two disappoint, try a larger model for this one step before changing the design. It would roughly double these small costs.
- **Only you can judge whether a story is fun.** The checks catch rules, not taste. If senseless or unsafe moments keep slipping into outlines, add an AI first-time listener before you see them (about $0.04 a round).
- **Age 7 is not in the phase 1 test.** Ages 6 to 8 get two failed tries instead of one, so check one book at that age before a story goes to parents.
- **A lesson saved on a child's profile replaces the story's trait.** Use a child with no saved lesson for test books.
- **Test books count toward the limit of 10 books a day,** admins included.
- **Not checked yet:** the real size and speed of the new AI calls, and whether the live site uses a different writing model from the default. The costs above depend on both.

---

## Left Out on Purpose

- New voices, and any parent access.
- A publish button.
- Stories starring newborns, pets or grandparents. Admins can't make a test book from those copies today.
- Books of other lengths than 20 pages.
- Adding outlines to stories parents already have. Worth its own test if phase 1 goes well.
- A paid AI comparison of the outline and the book. The planned line under each page does most of that for free.

**Found along the way (separate small fix):** if a book is started with a story id that doesn't match its theme, the app silently writes a different story instead of refusing (`lib/books/service.ts`).
