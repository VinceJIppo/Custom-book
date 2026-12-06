# StoryStar feedback plan

How customer edits, redraws and rewrite notes become better stories and pictures, without treating one family's taste as a flaw. Written 2026-12-06 from a read of the code at that date; file and line references may drift. Thresholds are proposed defaults to tune, not findings. No model is trained: the levers are prompts, rules, checks, defaults and per-family memory.



## Verdict on the three plans


Plan 1 (Capture first and keep it simple): THE BASE.
- Small team: best of the three. It has the smallest first version (about a week), keeps the owner in the loop, makes no model calls until data shows they are needed, and caps the review queue at 25 cards.
- Fit with the code: good. It writes the event when the parent clicks, not in the job handler, so retries cannot duplicate it. It uses pageId SetNull so events survive a whole-story rewrite.
- Privacy: good. Admin cards are text only.
- Cost: lowest of the three.
- Flaw vs preference: clear ordered questions, with worked examples.
- Weaknesses:
  - It blocks all capture until the new terms copy is live.
  - It redacts the rejected draft when saving it, so the family can never get that draft back.
  - It leaves PageVersion without check results, and restoreVersion keeps putting the wrong check result on the page.
  - Its per-event stat twin cannot count distinct families.
  - Family memory is thin.
  - It tests only on synthetic cases, but the task asks for testing on saved real cases.
  - One factual error: it proposes a new "what the child calls each grown-up" field. That field already exists (see the code checks below).

Plan 2 (Classify, cluster, propose, replay): BEST ENGINEERING, TOO BIG.
- Strongest provenance work:
  - PageVersion gets source, jobId and the picture check fields, with a guard against duplicate rows from retries.
  - restoreVersion is fixed to copy the right check result.
  - A StoryDraft table keeps the rejected story, and the old plans are kept before a re-plan.
  - A backfill script parses today's rows, which is the key to a starting baseline.
  - Example placeholders are rotated, and the plan adds a ship gate, cohort comparison and a rollback rule.
- Weaknesses:
  - About 28 days of work.
  - A model classifier, an Opus proposer and an automatic case bank are built before any data shows they are needed.
  - Larger privacy surface: real cases are saved automatically.
  - Its 85% agreement on 50 labels per category will take a long time at current volume.
- Code errors:
  - A feedback.classify job with userId null cannot exist, because GenerationJob.userId is required.
  - Its length rule depends on voice.maxWordsPerPage, which only one voice has.
  - The StoryDraft at story.ts:97 is not needed: that delete only clears a partial attempt when the job retries.

Plan 3 (Two loops on one capture layer): BEST ARCHITECTURE FOR SEPARATING FLAWS FROM PREFERENCES.
- Strengths:
  - A router sends each label to one place: preference to the family, fact to the profile, flaw to the site, and check calibration to the checks.
  - Consent is staged in three steps, so family-scoped capture is not blocked by the cross-family wording.
  - It treats names as facts saved to the profile. This is correct: the field exists and is already sent to the writer.
  - Best family memory: closed keys, suggestions the parent must accept, per child, can expire, and turns off if the parent edits against it.
  - It adds a prevalence rule, sends safety and skin-tone or hair issues to the owner at once, and checks the outcome after a fix.
- Code errors:
  - "Shorter pages" multiplies a words-per-page limit "inside storyBudget". storyBudget has no word limit.
  - A FeedbackCount table updated as each event is written cannot keep a distinct-families count without storing family ids.
- Other weaknesses:
  - K=8 families is a high starting bar at current volume.
  - It builds inferred family memory before any data shows repeat taste.
  - It tests on synthetic cases only.

The merge:
- Plan 1 gives the sequence and the owner loop.
- Plan 3 gives the router, the staged consent and family memory.
- Plan 2 gives the provenance fixes, the baseline backfill, real-case replay, the ship gate and rollback.


## Code checks that shaped this plan


1. Account deletion keeps the User row and anonymises it (lib/accounts/deleteAccount.ts:216-227). So a foreign-key cascade from User never fires. Book and ChildProfile cascades do fire (deleteMany at :201-202, and again in sweepDeletedAccount :246-262). Every new family table must therefore hang off ChildProfile or Book, never User alone.
2. GenerationJob.userId is required (prisma/schema.prisma:415), and the runner's money checks are per user (lib/jobs/runner.ts:32-41). Site-internal model calls belong in owner-run scripts, the way story-lab works today, or on the worker's guard timer. They should not be queued as jobs with no user.
3. Only one voice has a numeric word cap: maxWordsPerPage at lib/schemas/voices.ts:194. That cap feeds the prompt (storyPrompts.ts:159) and the verse check (storyText.ts:50). storyBudget (lib/books/budget.ts:27) counts characters and tries, not words. READING_LEVEL_RULES (lib/schemas/book.ts:17-21) gives sentence counts. So the "page was too long" rule needs measurement-only ceilings kept in lib/feedback and never sent to the model.
4. What a child calls a grown-up already exists. Grown-ups are ChildProfile rows with a nickname field (schema.prisma:155), and describeContext sends it as whatTheChildCallsThem (storyPrompts.ts:255). "Mom" changed to "Mama" is a profile fact to save, not a missing intake field.
5. Typed edits are not free. updatePageText runs checkNote, which calls moderate (pages.ts:81). A paid check records a moderation.check job with no bookId and no payload (moderate.ts:49). Saving the same text again hits a 24-hour cache (moderate.ts:14-16) but still writes a PageVersion (pages.ts:83-86).
6. Range rewrites:
   - Successful ones are saved with payload.scope "story" (recordSpend, review.ts:43-46).
   - Unchanged results and failures use scope "pages", without the range (review.ts:108, :133).
   - The local dev database shows a real row: {"note":"Pages 1 to 3: make Charlie braver","scope":"story"}.
7. Undo is recorded only as "Restored version N" (review.ts:163 calls restoreVersion). What was undone is the note on row N itself, because each row's note describes the change that replaced it. This works on the dev data: 3 restores point at "Story rewrite ..." rows and 3 at "Text edited" rows.
8. "Keep this picture" can be derived from today's rows. acceptFlagged changes only imageStatus (pages.ts:277). So: a page whose latest picture job has result.flagged true, whose result.key equals Page.imageKey, whose status is now ready, and which has no later restore was kept.
9. Picture usage spreads sumUsage(image.name, ...) and keeps the last part's model (illustrate.ts:267-272; types.ts:98). The old cover file is deleted at illustrate.ts:750.
10. deleteCharacterSheet is a soft delete (characters/service.ts:353). saveBible overwrites the AI-written description (service.ts:384-397). The page-rewrite placeholders are StoryReview.tsx:113 and PageEditorForms.tsx:65 ("make it shorter, mention Grandma, make it rhyme"). The picture-edit placeholder is PageEditorForms.tsx:129 ("make him smile", "add the dog", "nighttime"). The new-book form preselects stories[0] (SimpleBookForm.tsx:69).
11. CONSISTENCY_THRESHOLD is a code constant, 0.7 (lib/providers/anthropic/vision.ts:127), not a setting. emailAdminsOnce needs a new RateKind value (lib/rateLimit.ts:8).
12. Many prompt and picture rules changed on 2026-12-06: the calmer picture check, scene continuity, the whole-book redraw, and account limits removed in f29189c. Baselines must be split at that date.


## The plan in one paragraph


- Record every parent change once, at the moment it happens, with what it replaced and how the book was made.
- Label each change with free rules and the parent's own one-tap reason.
- Route each label to one place:
  - preference: that family's memory
  - fact: the family's profile
  - check calibration: the checks
  - flaw: one weekly review by the owner
- Change a prompt, rule, check, default or base story only when a flaw repeats across families.
- Test each change on saved real cases (words only, names removed) and on synthetic cases before shipping, then compare by prompt version after shipping.
- No model is trained, and nothing changes a prompt automatically.


## 1. What we capture


Provenance first. Every signal needs it, and it carries no customer content.
- lib/promptVersions.ts exports PROMPT_VERSIONS: one dated string each for story, voices, editor, revise, artDirector, image, pictureCheck, bookCheck, sheet and describer.
  - This follows STORY_JUDGE_VERSION (storyPrompts.ts:437).
  - It is bumped in the same commit as any prompt edit. Add one line to CLAUDE.md saying so.
  - The commit id is the fallback if someone forgets.
- Book.genInfo Json, stamped in createAndStartBookLocked (lib/books/service.ts:45). It holds:
  - appVersion: RENDER_GIT_COMMIT sliced to 12 characters, the way support/service.ts:242 does
  - PROMPT_VERSIONS
  - STORY_MODEL, the image model and VISION_MODEL
  - STORY_EFFORT
  - the flags PICTURE_CHECK, BOOK_CHECK, SET_PICTURE, STORY_REVIEW and CONSISTENCY_QA
  - It is stamped again on a whole-story rewrite and an admin whole-book redraw. The old stamp goes into that event.
- GenerationJob.appVersion and GenerationJob.promptVersion, set in enqueue (lib/jobs/queue.ts) and in recordInlineSpend (lib/credits/spend.ts:12).
- Book.approvedAt, set in approveStoryLocked (lib/books/pictures.ts:61).
- sumUsage keeps a models list, so picture feedback can be split by the image model, not the checker's model.

Signals. Each entry gives the capture point, what to store, and what is missing today.

### Words
1. Typed edit. Captured in updatePageText (pages.ts:75), used by the review Edit and the page editor.
   - Store: text before and after, stage (review when the page has no imageKey yet, pictures when it has one), word diff metrics, and a nameOnly flag.
   - Missing today: a same-text guard (return before checkNote, so no paid check and no version is made), and PageVersion.source.
2. One-page AI rewrite. Captured in reviseTextWithAILocked (pages.ts:109).
   - Store: the full instruction, reason chip, text before and after, and jobId.
   - Missing today: the rewritten text in any record (it lives only in Page.text), and the instruction is cut to 300 characters including the prefix (pages.ts:49).
3. Range rewrite. Captured in rewritePageRangeLocked (review.ts:93).
   - Store: range {lo, hi}, note (up to 600 characters), chip ids, text before and after for every page in the range (including pages the model left unchanged), an unchanged flag, and failures with their range.
   - Missing today: the scope fix in recordSpend, the chip ids, and the unchanged pages.
4. Whole-story rewrite. Captured in rewriteWholeStoryLocked (review.ts:65).
   - Before the delete at :79, write a StoryDraft row: title, outline (with editorNotes), every page's text, and the parent's earlier edits taken from PageVersion.
   - Also store the note and chip ids.
   - Missing today: everything about the rejected draft. It cascades away, and options.storyFeedback keeps only the latest note and a summary of up to 1,500 characters.
5. Undo and restore. Captured in undoRewrite (review.ts:157) and restoreVersion (pages.ts:250).
   - Store: the version restored, the source or note of the change that was undone, and the minutes since that change.
   - Fix restoreVersion so it copies the restored version's check fields back. Today it forces "ready" and leaves the wrong issues on the page (pages.ts:266).
6. Page reorder. Captured in movePage (pages.ts:229).
   - Store: from and to. Nothing is recorded today.
7. Story approval. Captured in approveStoryLocked.
   - Store: approvedAt and a StoryDraft with reason "approved", keyed by page id so reorders and admin redraws cannot misalign it.
   - Also store a per-book scorecard: pages edited, typed edits, AI rewrites, range rewrites, whole rewrites, undos, chips used, words in the original and in the approved text, the share of words changed (version 1 against the approved text), and review minutes.
   - An approval refused for credits or the daily budget becomes its own event kind, with no text.
8. Quick-change chips (StoryReview.tsx:124). Send the ids of clicked chips still in the note as a hidden field. Rotate the example placeholders (StoryReview.tsx:113 and :174, PageEditorForms.tsx:65 and :129) and record which set was shown.
9. Instructions given up front (options.instructions, storyAbout, cast part, lesson, dedication). These are already frozen on the book. They are the baseline the rules compare against, not feedback.

### Pictures
10. "Change this picture" and "Redraw". Captured in requestNewArtLocked (pages.ts:158).
    - Write the event at the click with: mode, note, reason chip, and a "before" holding {imageKey, qaScore, qaIssues, imageStatus}.
    - Put feedbackId in the job payload. The job fills in "after" {qaScore, qaIssues, flagged, kept} once, keyed by jobId.
    - New PageVersion columns: source, jobId, qaScore, qaIssues and imageStatus. snapshotPage skips the write when a row for (pageId, jobId) already exists. That stops duplicate rows from retries (illustrate.ts:634, :689).
    - Dependency: open task #107 (Fix Change the picture in the page editor). Edit signals are unreliable until it ships.
11. "Keep this picture". Captured in acceptFlagged (pages.ts:274).
    - Store: the issues the parent overrode. Nothing is recorded today.
12. Cover redraw. Captured in requestNewCoverLocked (pages.ts:190).
    - Store: note, reason, and the old cover's score. The coverHandler result keeps only qaScore today.
    - Keeping the last 2 covers is optional and comes in Phase 7.
13. Layout change. Captured in changeLayout (pages.ts:213).
    - Store: from, to and textZone.
14. Automatic checks. The per-page check result moves into PageVersion. Before artDirectHandler overwrites the outline (review.ts:224-239), push {at, set, coverScene, artText, bookCheck} onto outline.planHistory and keep the last 3. Today planGaps and breaks vanish on a re-plan.

### Characters
15. Character redraw, with or without a note. Captured in startCharacterSheetLocked (characters/service.ts:229).
    - Store: the note, the round and a new CharacterSheet.previousSheetId (the drawing it corrects).
16. Character approved or replaced. Captured in approveSheetOption (:289).
    - Store: tries before approval, and whether an earlier approved character was replaced.
17. "Fix a detail" (bible edit). Captured in saveBible (:384).
    - Keep the AI-written description in a new CharacterSheet.aiBible on the first edit, and record the names of the fields changed.

### Other sources

Already stored, and read as they are.
- SupportRequest rows in category "changes" or "safety", linked by bookId. Safety goes to the owner the same day.
- Paid live orders: the strongest positive signal.
- outline.editorNotes, outline.bookCheck (breaks and planGaps), and BookExport.preflight.

### Not feedback on purpose
- Deleting a book, child or account. This is a privacy action and has no event kind.
- Abandoned books. Counted in aggregate only.
- Admin whole-book redraws. Kept only as a baseline for later restores.
- Admin and test books. Flagged with isAdminEmail and excluded from every number.
- Saving the same text again.
- Notes refused by the word check. Counted, never stored.

### The record
FeedbackEvent fields:
- Links:
  - childId: required, FK to ChildProfile with onDelete Cascade
  - bookId: FK Cascade
  - pageId: FK SetNull, so the event survives a whole rewrite
  - userId, characterSheetId and jobId
- What happened: kind, stage, admin, and shareOk (the account's setting at write time).
- What the parent did: note (raw, up to 600 characters, family only), chips, reason, remember (true or false) and range.
- Content and numbers: before and after (raw, family only), metrics (numbers only), and redacted {note, before, after}, the only fields any cross-family reader may use.
- Grouping: dims {themeId, starterId, voice, readingLevel, style, storyNumber, pageCount, appVersion, promptVersions}.
- Labels: tags, label, lever, labelSource (rule, parent, owner or model), issueId (FK SetNull) and reviewedAt.

A single helper, lib/feedback/record.ts recordFeedback(tx, ...), runs inside each caller's existing transaction and never throws: the parent's action always succeeds. Two schemas change: edit prisma/schema.prisma, regenerate prisma/postgres/schema.prisma with scripts/prisma-postgres.mjs, and add a migration with scripts/new-migration.mjs.


## 2. How each signal is labeled


Where each label goes:
- preference: that family's memory only (section 4). Never counted toward site changes.
- fact: offered as a one-tap save to the family's profile. If many families supply the same missing fact, the intake form changes.
- flaw: counted toward site issues, with a lever.
- fixFailed: a flaw in the fixing step (the rewriter, the redraw, a continuity fix or a whole-book redraw), not in the first draft.
- check calibration (falseAlarm, agreed, miss): tunes the checks, not generation.
- unclear: counted, never drives a change.

Which label wins: the owner's verdict, then the parent's reason chip, then the rules, then an optional model.

The rules, in order. The first one that decides wins.
1. Never a signal: deletions, admin or test books, same-text saves, refused notes, admin whole-book redraws.
2. Safety comes first. A "safety" support request goes to the owner the same day. So do likeness misses on skin tone or hair, whatever the count.
3. Automatic signals are never preference. These are check issues, set pictures that fail, and text shrunk to fit in print. Each is a flaw in the step that produced it.
4. Undo or restore labels the change that was undone, read from the restored row's source or note:
   - a parent's AI rewrite or range rewrite: fixFailed.rewriter
   - the parent's own redraw or edit: fixFailed.redraw (high variance, not taste)
   - "Continuity fix" or "Whole book redraw": fixFailed.autoFix
   - It never says anything about the first draft.
5. Check calibration:
   - Keep this picture on a flagged page: check.falseAlarm.
   - A redraw of a flagged page: check.agreed, and the picture counts as a flaw.
   - A redraw with a flaw reason of a page that passed: check.miss.
6. The parent's reason chip is taken as given:
   - "Just want a different one", "Just our taste" and "Our family's way of saying it": preference.
   - "A detail about our family is wrong": fact.
   - "Doesn't look like them", "Doesn't match the words", "Something is missing", "Too long", "Too hard to read aloud" and "Doesn't make sense": flaw candidates, settled by rule 7.
7. Was it already required? Compare the fix with what the generator was given.
   - Words: options.instructions, storyAbout, cast[].part, lesson, dedication, childSnapshot and castSnapshot facts (names, nickname, pet type, favorites), theme.contentRules, and the level's limits.
   - Pictures: the page's words, scene.mustShow, the bible fields and the castSnapshot looks.
   - If the parent is adding back something that was required, it is a flaw (instructionMissed or alreadyRequired), even when it reads like taste.
8. Names and family facts. The diff changes only names or relationship words.
   - If the new name is already in the snapshots, it is flaw.wrongName: the model used the wrong one. This overlaps task #104.
   - If it is in no snapshot, it is a fact. Offer to save it as that grown-up's nickname, which is already sent as whatTheChildCallsThem.
   - A correction to a detail that was never supplied is a fact.
9. Personal additions are preference: in-jokes, family details, new people or places, a setting or mood ("set it at the beach", "mention Grandma", "nighttime", "make him smile").
10. Taste words are preference: funnier, rhyme on a voice not meant to rhyme, cuter, a pose or colour, outfit, cover pose or who is shown, and the signatureOutfit and otherDetails bible fields.
11. Length and reading level:
    - The original page was over the measurement ceiling for its voice and level, and the parent cut it under: flaw.length.
    - It was already within the ceiling and the parent cut it anyway: a family preference for shorter pages.
    - Ceilings: maxWordsPerPage where the voice has one, else a value in lib/feedback built from READING_LEVEL_RULES. The owner sets them, and they are never sent to the model.
    - "Simpler words" on a page that fails readingRule is flaw.readingLevel.
12. Prose:
    - Spelling, grammar or punctuation fixes: flaw.prose.
    - A whole sentence rewritten at about the same length: a prose candidate, decided only by repetition across families.
    - A page reorder: a pacing candidate.
13. Bible field edits:
    - hair, eyes, skinTone, faceShape, glasses, freckles: flaw.likeness (the describer or the sheet).
    - signatureOutfit, otherDetails: preference.
    - A redraw with no note: weak dislike, unclear unless it repeats.
14. Anything else is unclear.

Repetition rules. These decide who acts.
- The same preference again in one family goes to family memory only, and that family is left out of site-wide counts for that tag.
- A flaw becomes a candidate site issue when all of these hold:
  - the same tag, on the same lever and dimensions (base story, voice or reading level)
  - at least 5 distinct families within 8 weeks, each family counted once
  - a rate at least 2 times the site rate for that tag, with at least 20 books in the cell
  - Once volume allows, replace the 2-times test with a Wilson lower bound.
- A preference held independently by at least 30% of families on one base story and level means the default is wrong. The fix is a new default or a visible choice, never a silent rule for everyone.
- An objective rule break that a free check can catch (a title comma, a lowercase title start, a page over its ceiling) gets the check even from one family. No prompt change is needed for that.
- Weighting:
  - Notes made only of chip words count at half weight, and chip rates are measured per time the panel was shown.
  - Text edits made after pictures count double, because the problem got past review.
  - Approving with no edits is a weak positive, because rewrites cost credits.
  - A paid order is the strongest positive.
- After a fix ships, check the outcome. If edits fall for most families but others start editing against the fix, it was preference: move it to family memory or make it a choice.

Worked examples:
- "Make it shorter" on level 2-4 pages that were over the ceiling, for one base story, in 7 families: flaw.length. The lever is that voice's level text, or the base story's beats.
- "Mom" changed to "Mama" on every page, and the grown-up has no nickname: fact. Offer to save "Mama" as what the child calls them.
- "The dog should be there" when the page's words mention the dog: flaw.missingRequired. The lever is the art director's mustShow.
- "Curlier hair" on a character redraw when the bible says straight: flaw.likeness.hair.
- "Make him smile" on page 4: preference.
- A restore of a "Continuity fix" version: fixFailed.autoFix. If it repeats, look at BOOK_CHECK=redraw.


## 3. How patterns become changes


Who reviews: the owner, about 30 to 45 minutes a week, on /admin/feedback. The page is gated like app/admin/spend/page.tsx:18-19 and added to the admin nav (app/layout.tsx).

From card to issue:
1. The page shows at most 25 cards a week, ordered by value:
   - whole rewrites
   - undos and restores
   - check misses
   - likeness bible edits
   - missed instructions
   - pages redrawn 2 or more times
   - support requests about changes
   - then a random sample of the rest
2. Each card shows only redacted text and no images: the kind, base story, page number, stage, note, a word diff, the check issues before and after, and the page's mustShow.
3. The owner clicks Flaw, Preference, Fact, Check or Unclear, and can attach the card to a FeedbackIssue. A FeedbackIssue holds:
   - title, written in the abstract with no customer words
   - lever and dimensions
   - status: watching, testing, shipped, rolled back or not a flaw
   - shippedPromptVersion, the numbers before and after, and notes
4. When a candidate threshold (section 2) is met, the owner writes the fix as an abstract rule. Customer words are never pasted into prompts, voice guides, base stories or fixtures, because terms.ts:320 already warns that other families' books share story words.

Testing on saved real cases before shipping (stories):
- Saved real cases (FeedbackCase), words only:
  - The owner clicks "Save as test case" on a card, 3 to 6 per issue, only from families whose sharing setting allows it.
  - The case holds a redacted StoryContext shaped the way storyContextFor builds it (lib/books/context.ts:10). Names are swapped for the workshop stand-ins (Theo, Mama, Pip), and the age is replaced by the reading level.
  - It also holds the redacted original text, or the StoryDraft for a whole rewrite, the redacted instruction, and an abstract flaw statement.
  - It is deleted with the family (cascade) and after [FEEDBACK RETENTION]. Cases live in the database, never in git or the gitignored story-lab/ folder.
- Synthetic fixtures: 2 or 3 per issue, hand-written in workshop/feedback-cases/ with no source wording.
- Regression set: the base stories behind the 6 owner-approved examples in workshop/small-and-brave/examples, run through scripts/story-scorecard.ts --parent.
- Replay: a new scripts/feedback-replay.ts built on story-lab's setup.
  - It runs each case 3 times from main (before) and from the branch (after).
  - Page-rewrite cases call the provider's reviseText (revisePrompt, storyPrompts.ts:707).
- Scoring:
  - Free checks: words per page against the ceiling, verseProblems, title rules, and the required role or pet present.
  - A fixed case judge with its own version string asks "Does this story have <flaw>?" twice, in swapped order.
  - scripts/story-judge.ts compares the regression set pairwise with its held-fixed judge.
- Ship gate (defaults for the owner to tune):
  - The target flaw appears in at most half as many runs as before.
  - At most 1 new failure in 10 on other open issues' cases.
  - story-judge: the new version wins at least as often as the old, and no criterion loses by 3 or more pairs out of 10.
  - Cost per story rises by at most 10%.
  - Title rules pass 100%.

Testing pictures:
- Real pictures are never replayed, because they are a child's likeness.
- The flaw is reproduced as a synthetic scene with the generic child from scripts/picture-probe.ts or scripts/compare-image-providers.ts, about 10 pictures on each side.
- Scoring: the existing picture check, plus "is <required thing> visible?", plus the owner's eye.

Measuring after shipping:
- Bump the PROMPT_VERSIONS entry and mark the issue shipped with that version.
- Compare the target tag's rate per 100 books by prompt-version cohort: 4 weeks before against 4 weeks or 50 customer books after, whichever comes later.
- Reweight to the before cohort's mix of base stories and levels, because each base story fixes its own voice.
- Guard metrics:
  - share approved with no edits
  - whole rewrites per 100 books
  - cost per book
  - paid orders per ready book
- Roll back if the target rate falls less than 30%, or if a guard metric gets worse beyond its margin.
- When volume allows: a 50/50 split by a hash of the book id, recorded in genInfo.

Which lever each flaw points to:
- Length or reading level: READING_LEVEL_RULES, the voice's readingLevels and maxWordsPerPage, and readingRule (storyPrompts.ts:154).
- Prose or voice: the voice guide and editorNote (voices.ts).
- Plot: the outline and spine prompts, the editor rubric, and storyBudget when the cast is crowded.
- Instruction missed: how describeContext (storyPrompts.ts:228-283) places extraInstructionsFromParent and each cast part.
- Wrong name: the name rules (task #104).
- One base story: its starter in themes/*.json, or its houseOrder.
- Picture does not match the page: the art director prompt and lib/providers/image/prompt.ts.
- Likeness: the sheet prompt variants (handlers/characters.ts, image/prompt.ts) and the describer.
- Check false alarms or misses: CONSISTENCY_THRESHOLD (vision.ts:127), the plan-line checks, and PICTURE_CHECK.
- Continuity: bookCheck.ts and set.ts.
- Text shrunk to fit in print: paginate.ts and the layout choice.
- Facts: the intake forms (ChildForm, FamilyForm).
- A preference many families share: defaults, such as stories[0] at SimpleBookForm.tsx:69 or DEFAULT_VOICE, or a new visible option.
- Where our own editor fits: if outline.editorNotes already named the problem, the lever is the rewrite step. If it did not, the lever is the editor rubric.


## 4. Per-family preferences


What is remembered: FamilyPreference rows.
- Fields:
  - childId: required, cascade. Preferences are per child, so a 3-year-old's "shorter" never reaches an 8-year-old sibling.
  - userId, key and value (up to 120 characters, already passed by checkNote)
  - source: stated, accepted or inferred
  - status: suggested, active or off
  - evidence (event ids), booksSeen, the readingLevel when it was learned, lastAppliedAt
- Keys come from a closed list:
  - Words: pageLength (shorter), storyLength (pages), rhyme (yes or no), tone (gentler, sillier or calmer), ending (gentle or funny), petPart (bigger), grownUpPart (bigger), avoid (up to 5 short phrases).
  - Pictures: timeOfDay and preferredTextZone.
- Names are not preferences. They are saved as facts on the profile (a grown-up's nickname, the pet's name), with the parent's one-tap yes.

How a preference is learned:
- Stated: the parent ticks "Remember this for next time" under a note, or picks the reason "Our family's way of saying it". It becomes active for that child at once.
- Inferred (Phase 5b, built only if Phase 4 data shows repeat taste): the same key in 2 different books, or one direction on at least 3 pages of one book. Example: cutting pages that were already within the ceiling. An inferred preference becomes "suggested" and is asked as a question on the next book form ("You often shorten pages. Start shorter next time?"). It is never active until the parent says yes.

How it is applied to the next book:
- createAndStartBookLocked freezes the active preferences into a new optional BookOptions.familyPrefs field. Books stay reproducible, and site numbers can be split by it.
- Where a real option exists, the preference sets the option. Example: storyLength sets the form's default.
- Everything else goes into a short "thisFamilyLikes" block in describeContext, placed after the story, budget and safety rules and marked as never overriding the reading level, the budget or safety. "Shorter pages" means "keep pages at the short end of the level". It does not change any limit.
- Picture preferences go into the art director's input (artDirectHandler).

Visibility and guardrails:
- The new-book form (SimpleBookForm) shows a "What we remember" card, with each item as a toggle for this book.
- The child page has a "What StoryStar remembers" section with Turn off and Clear all.
- A level-tied preference drops back to "suggested" when readingLevelForAge moves the child to a new level.
- A preference expires after 12 months, or after 3 books without being reinforced.
- If the parent edits against an applied preference twice, it turns off.
- New UI follows BRAND.md and tokens.css: secondary or ghost styling, never a second persimmon button. The child's name may use the script font. Headings start with a capital and have no comma. Everything works in Daytime and Bedtime at 390px.

Measure:
- How often the same key is asked for again on books with the preference, against that family's earlier books. Target: half as often.
- Share of shown preferences kept on. Target: at least 70%.
- How often parents turn a preference off.


## 5. Privacy


Three tiers.

Tier 1. The family's own records: raw notes, before and after text, StoryDraft, FamilyPreference, aiBible, and cover history if built.
- These never leave the family. They cascade through ChildProfile or Book.
- They also serve the parent: getting an earlier story back, remembered preferences, a correct history.

Tier 2. Content-free counts: FeedbackStat.
- Written weekly from live events: week, kind, label, lever, starterId ("custom" for custom themes), voice, readingLevel, style and promptVersion, with counts of events, books and families.
- No user id, book id or text. Cells with fewer than 5 families are hidden on display.
- They survive deletion, like SpendLog. A family deleted before the weekly rollup is simply not counted.

Tier 3. Cross-family use of words, with names removed.
- Covers: the admin cards, saved cases, and the optional model tagger.
- Only redacted fields, and only from accounts whose setting allows it.
- Opted-out families still get Tier 1 and appear in Tier 2 counts.

Redaction: lib/feedback/redact.ts, a pure function run at write time into the redacted field.
- Names from childSnapshot (firstName, nickname, petName, friends) and castSnapshot (names, nicknames, relationship words) become [HERO], [GROWNUP_1], [PET] and [FRIEND_1]. The swap is case-insensitive and covers possessives.
- Numbers are removed, and exact age is replaced by the reading level.
- Any remaining capitalised word that is not a common word is masked as [NAME?]. If more than 2 are left, the text is withheld from Tier 3.
- Unit tests use the synthetic Theodore and Teddy child from tests/helpers.ts and need no database.

Pictures:
- Drawn pages, character drawings, photos and bibles never cross families.
- The admin page has no image view, so photo-privacy:139 ("no screen for viewing those photos") stays true.
- Picture cases are synthetic.

Deletion:
- Every new family table has a required childId or bookId with onDelete Cascade, so deleteChildEverything (children/service.ts) and deleteAccount, which deletes all children and books at deleteAccount.ts:201-202 and again in the sweep at :246-262, remove them.
- Do not rely on a User cascade: the User row is anonymised, not deleted (:216-227).
- Add explicit deleteMany calls next to the generationJob delete at :189 anyway, to make the intent clear.
- deleteCharacterSheet only soft-deletes, so it must also delete events with that characterSheetId and clear aiBible.
- Kept covers, if built, must live under the child's storage prefix, so the existing deletePrefix calls remove them.
- Deletion is never counted as feedback.

Logs and spend:
- Feedback code logs ids only. lib/log.ts strips images, not names.
- Internal model calls never use recordInlineSpend, which charges the parent's credits (spend.ts:35). terms.ts:229 says credits pay for the parent's own AI work.
- They also never use logSpend with a null user, which would count against FREE_DAILY_BUDGET_USD and could hold free accounts' jobs until tomorrow.
- They start as owner-run scripts, like story-lab, outside SpendLog. If anything moves into the worker, add SpendLog.internal, leave it out of the free figure and the alerts, and cap it with a daily budget.

Wording changes needed. These say what each change must cover. They are not the legal text.
- (a) Family memory and fuller history. lib/legal/terms.ts section 5 (the purposes at :75-81): say that StoryStar remembers the changes a parent makes, so that family's next books start closer, and that the parent can see and clear this. The owner decides whether "run StoryStar for you" already covers it.
- (b) Counts after deletion. app/photo-privacy/page.tsx:170 says only a spend log survives deletion. It must also mention anonymous counts of changes (never what was made, never linked to the family). terms.ts:71 (the license ends on deletion) should say the same.
- (c) Cross-family improvement. Add a new purpose bullet in terms.ts section 5: improve how StoryStar writes and draws, using the changes and notes parents make, with names removed. Its limits:
  - never photos, characters or pictures
  - never copied into another family's book
  - people change prompts and rules, and no AI model is trained
  Other changes for (c):
  - Add a line to the Anthropic row of the provider table (terms.ts:286-289) if redacted notes or saved cases are sent to Anthropic for replay or tagging.
  - Decide whether "never ... to train anything" (photo-privacy:144; terms.ts:15, :69, :255; photo-privacy:38) needs a clarifying sentence.
  - Add a sharing setting on app/account/page.tsx.
- Retention: fill the existing [BACKUP RETENTION] (photo-privacy:174), and add a new [FEEDBACK RETENTION] for redacted text and saved cases.


## 6. Phases


Phase 0. Owner decisions. About half a day of copy, done alongside Phase 1.
- D1: is family-scoped history and memory covered today, or does it need sentence (a)?
- D2: wording (b).
- D3: wording (c), and whether the sharing setting starts on or off. Recommendation: off for existing accounts until the new terms apply.
- D4: the retention values.
- D5: who besides the owner may open /admin/feedback.
- What each decision unblocks:
  - Phase 1 needs none.
  - Phase 2 needs D1.
  - Phase 4 counts need D2.
  - Phase 4 text cards and Phase 6 need D3.

Phase 1. Baseline and stamps. 2 to 3 days. Small and useful on its own.
- scripts/feedback-baseline.ts:
  - read-only, modelled on scripts/costs.ts
  - counts only, never text
  - customer accounts only (excluding isAdminEmail and deleted accounts)
  - split by base story, voice, level and week, and before and after 2026-12-06
  - computes the section 7 metrics
- Provenance: PROMPT_VERSIONS, Book.genInfo, Book.approvedAt, and GenerationJob.appVersion and promptVersion.
- sumUsage keeps the models list.
- Noise fixes:
  - the same-text guard in updatePageText
  - range rewrites recorded with scope "pages" and {lo, hi}
- Value on its own: real numbers per base story this week. From now on every book records how it was made, so later comparisons work.

Phase 2. Capture. 4 to 5 days.
- New tables: FeedbackEvent and StoryDraft.
- New columns:
  - PageVersion: source, jobId, qaScore, qaIssues, imageStatus
  - CharacterSheet: previousSheetId, aiBible
- outline.planHistory.
- The fix to restoreVersion.
- recordFeedback at every capture point in section 1, with redaction at write time.
- The deletion lines.
- scripts/feedback-audit.ts checks that each rewrite, redraw, restore and approval in GenerationJob and PageVersion has exactly one event.
- Tests that write to the database run serially and never alongside another vitest run.

Phase 3. Labels and parent reasons. 2 to 3 days.
- Pure modules with unit tests: lib/feedback/rules.ts, diff.ts and redact.ts, plus the measurement ceilings.
- Optional reason chips:
  - picture Change and Redraw (PageEditorForms.tsx:121-147)
  - RedrawCover
  - Ask for a rewrite (StoryReview PageCard)
  - the change panel
- The "Remember this for next time" checkbox, the chip-id hidden field, and placeholder rotation.

Phase 4. The owner's review page and digest. About 3 days.
- /admin/feedback: scoreboard, check calibration, top tags, the queue, issues.
- FeedbackIssue, and the weekly FeedbackStat rollup.
- A weekly email: emailAdminsOnce with a new RateKind "feedback.weekly", sent from the guard timer in scripts/worker.ts:49-52 next to checkSpendAlerts. Counts and top tags only, never customer text.
- Then collect 4 weeks before changing any prompt. Synthetic-fixture fixes for obvious rule breaks can go earlier.

Phase 5. Family memory. 3 to 4 days.
- 5a: stated preferences and name facts.
- 5b: inferred suggestions, only if Phase 4 shows repeat taste. 1 to 2 more days.

Phase 6. Test changes on saved real cases. 3 to 4 days.
- FeedbackCase, scripts/feedback-replay.ts, the case judge, the ship gate, cohort comparison by prompt version, and the rollback rule.

Phase 7. Optional, only if the data asks. 1 to 2 days each.
- A Haiku tagger, as an owner-run script, if more than 30% of events stay unclear.
- Keep the last 2 covers, and their check results, in outline.coverHistory.
- The 50/50 split by book id.
- Print auto-fix counts: autoFix's count and the data-fit scales saved on BookExport.
- Photo-check verdict fields: ok, problems and cropWouldHelp, text only.
- An optional "How did it read aloud?" rating when the book is ready. It is never shown publicly as a review or rating.
- A separate SpendLog kind for redraws (page.illustrate.redraw).

Core total: about 17 to 22 working days. Phases 1 to 3 and 5a serve parents and the owner even if cross-family use (D3) is never approved.

Cost of extra model calls (prices from lib/cost/prices.ts, checked 2026-11-20):
- Phases 1 to 5: none.
- The family block adds about 150 tokens to roughly 6 Sonnet calls, about $0.002 a book.
- Replaying one story-rule change: about $15 to $25.
  - 6 cases x 3 runs x 2 sides at $0.25 to $0.45 a run (story-lab header)
  - plus the case judge at about $1
  - plus about $4 for new regression stories and $2.50 for 10 story-judge pairs
- A picture-rule change: about $3 (20 pictures at $0.04 at 1K, plus checks at $0.03).
- The optional Haiku tagger: about $0.00035 a note (2,000 tokens in and 300 out at $0.10 and $0.50 per million).


## 7. Metrics and starting numbers


All metrics are for customer books only, show N for every figure, hide cells with fewer than 5 books, and are split by base story, voice, level, style and prompt version. "Today" means the figure can be computed now from existing rows by Phase 1's baseline script.

Story
- Share of approved books with no text change before approval. TODAY.
  - Approval = a book.artdirect job without payload.whole.
  - Text change = a PageVersion created before approval whose note starts "Text edited", "Text revised: " or "Story rewrite ", plus whole rewrites.
- Whole rewrites per 100 books reviewed. TODAY: page.revise jobs whose payload.note starts "Whole story:" (they cost 0, so they are not in SpendLog).
- Range rewrites per book. TODAY: page.revise jobs whose note starts "Pages ". Unchanged results (payload.unchanged) and failures (payload.failed) are counted separately.
- One-page AI rewrites per book. TODAY: page.revise jobs with payload.pageId.
- Typed edits per book and pages edited per book. TODAY, approximate: "Text edited" versions, after dropping same-text saves by comparing each version with the next state.
- Undo rate after a range rewrite. TODAY: restores of a row whose note starts "Story rewrite", divided by range rewrites.
- Share of words changed, original against approved. TODAY, approximate: PageVersion version 1 against outline.artText[storyNumber]. Wrong after a reorder or an admin redraw. Exact after Phase 2.
- Median minutes to approval. TODAY: the approval job's createdAt minus the first story page's createdAt.
- Text edits after pictures per book. TODAY: text versions whose imageKey is set.
- Books left in story_review for more than 7 days. TODAY. Refusals for credits or budget are separable only after Phase 2.
- Chip use. Phrase matching only TODAY. Exact after Phase 3.
- Missed instructions per 100 books. After Phase 3.

Pictures
- Parent redraws and edits per ready book. TODAY: page.illustrate jobs with payload.redraw and no fix or whole, plus page.edit jobs. Count jobs, not PageVersion. Also the share with a note.
- Cover redraws per ready book. TODAY: book.cover jobs with payload.redraw.
- Restores per book, split by what was undone. TODAY: the note on the restored row (Redraw, Edit, Continuity fix, Whole book redraw, Text revised, Story rewrite).
- Check calibration. TODAY, derived from consecutive picture jobs per page:
  - flagged then redrawn (agreed)
  - flagged then kept (derived as in code check 8)
  - flagged and left
  - passed then redrawn (miss candidate)
  - Exact after Phase 2.
- Continuity breaks, planGaps and fixes per book. TODAY only where outline.bookCheck has not been reset. Kept after Phase 2.
- Layout changes per book. TODAY: "Layout: " versions.
- Split by image model. Only after Phase 1.

Characters
- Tries before approval per child and style. TODAY.
- Share of tries with a note. TODAY.
- Approved characters later replaced. TODAY: status rejected with approvedAt set.
- Bible edits by field. Only after Phase 2.

Outcome
- Paid live orders per ready book. TODAY.
- Support requests about changes or safety per 100 books. TODAY.
- Fix-up spend per book: page.revise, page.edit and redraw jobs. TODAY.
- Story model split: usage.model on story jobs. TODAY.

Feedback loop health
- At least 95% of events captured (the audit script).
- Less than 30% unclear.
- Every queue card given a verdict each week.
- At least 30% of redraws and rewrites carry a reason after 4 weeks, with no drop in the approval rate.

Starting numbers: none can honestly be given from this environment.
- The only database here is the local dev database: 3 owner or test accounts, mock image provider, 114 books, 71 page versions. That is not customer data.
- The derivations above were dry-run read-only against it, and they work:
  - approvals found
  - undos traced to their "Story rewrite" rows
  - the range-scope bug confirmed
  - the kept-flagged derivation runs
- The real starting numbers come from running scripts/feedback-baseline.ts read-only against production in Phase 1.
- Use books created after the 2026-12-06 deploys as the baseline, because the picture check, continuity and redraw limits all changed that day.

Targets after fixes:
- Each shipped issue's tag rate halves in its new prompt-version cohort, while no other tag rises.
- Site trends to watch: approved with no edits up; whole rewrites per 100 down; words changed down; redraws and restores per book down; check misses down; minutes to approval down; paid orders per ready book holding or rising.
- The edit rate is never a target on its own.


## 8. Risks and open questions for the owner


Risks
- Low volume. At 5 families per pattern, the first site-wide changes may take months. Do not ship prompt changes from fewer families, except for safety, likeness of skin tone or hair, and rule breaks a free check catches.
- A falling edit count can be gamed. It also falls when parents give up, when credits discourage edits, or after pricing changes (account limits were just removed in f29189c). Always read it beside paid orders and abandoned books.
- Confounding:
  - Base stories fix their own voice, so story and voice cannot be separated.
  - The preselected first story inflates its share.
  - The chips and placeholders put words in parents' mouths.
  - Mitigations: reweight cohorts, rotate placeholders, and normalise chip rates.
- Redaction will miss unusual names and nicknames. The withhold rule and text-only cards limit the damage, and a miss stays inside the owner's own admin view.
- Staff access is new. Even with names removed, reading other families' words is a new kind of access. It depends on D3 and D5.
- Dependencies on open tasks:
  - #107: "Change this picture" must work before edit signals mean anything.
  - #104: wrong-name flaws overlap the "Mom Natalie" fix.
- Admin whole-book redraws and re-plans overwrite plans. planHistory keeps only the last 3.
- Schema work in both Prisma schemas and a Postgres migration. Tests must run serially because the test database is shared.

Open questions
- D1, D2 and D3 above.
- Should the sharing setting default to on or off, and should events from before the new terms ever be used across families? Recommendation: counts only.
- Is improving prompts by people outside what the site means by "train anything"? Or should that sentence be clarified?
- Who besides the owner may see /admin/feedback?
- Should parents be able to bring back a rejected story ("Bring back the earlier story") and an earlier cover? Both are cheap once StoryDraft and cover history exist.
- Should a "How did it read aloud?" rating be added? It would be a private signal only, never shown publicly.
- Is 30 to 45 minutes of review a week sustainable, or should Phase 7's tagger come sooner?


## Placeholders


- [BACKUP RETENTION]: existing, app/photo-privacy/page.tsx:174.
- [FEEDBACK RETENTION]: new. How long redacted text and saved cases are kept.

All thresholds in this plan are proposed defaults for the owner to tune, not findings: 5 families, 8 weeks, 2 times the site rate, 20 books, 30%, half, 10%, 25 cards, 3 to 6 cases, 12 months, 3 books and 70%. No prices, ratings, reviews or customer numbers were invented.
