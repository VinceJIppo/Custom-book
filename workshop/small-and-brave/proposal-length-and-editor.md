# Proposal: Page Length and the Editor Note

Status: proposal for the owner's approval. Nothing here is built. Building it changes the app, so it waits for the owner's go-ahead (and belongs in `to-build.md` once the voice is approved).

## The Problem

In every round, two things keep coming back no matter what the voice guide says:

1. **Pages run long.** The guide asks for short pages, but samples come out at 45 to 70 words a page for ages 4 to 6.
2. **Reasons creep in** ("because the hill was big", "so nobody got hurt") and explain away jokes and details.

## Why It Happens (from reading the code)

**Length**
- For prose, the app only tells the writer a sentence count ("Two or three short sentences per page", `READING_LEVEL_RULES` in `lib/schemas/book.ts`). Nothing ever counts the words.
- Verse voices do get a hard check. `verseProblems()` in `lib/schemas/storyText.ts` counts the words on each line, and `lib/providers/anthropic/story.ts` sends any page over the limit back for a redraft. Prose has no such check, so long pages pass straight through.

**Reasons**
Three instructions in `lib/providers/anthropic/storyPrompts.ts` push the writer to explain everything:
- **Writing step:** "Say the reasons out loud in the words ("because...", "so...")".
- **Rewrite step:** "every reason is said in the words".
- **Editor step:** a test reader hears the story without the plan. "every reason they say is 'not said'" counts as a major problem to fix.

On top of that, the editor only ever sees the voice's *name*, never its style guide, so it can't know that a voice wants a lighter touch.

These rules are good for the other voices: they're why stories make sense. They just need a gentler setting for this one.

## The Proposed Changes

### 1. A word cap per page, checked like verse

- Add an optional `maxWordsPerPage` (one number per reading level) to each voice in `lib/schemas/voices.ts`.
- Add `proseProblems()` next to `verseProblems()` in `lib/schemas/storyText.ts`. It flags any page over the cap, with an instruction like "Page 4 has 58 words; keep it to 40 or fewer."
- Use it in `story.ts` exactly where the verse check is used, so long pages get one redraft.
- Put the number in the reading rule (`readingRule()` in `storyPrompts.ts`), so the writer and the editor both see it.
- **Proposed caps for Big-hearted adventures:**
  - Ages 2 to 4: 20 words
  - Ages 4 to 6: 40 words
  - Ages 6 to 8: 60 words
- The owner-approved trimmed giant story (`examples/giant-who-flipped-the-board.md`) runs 28 to 42 words a page at ages 4 to 6, so 40 fits.
- Other voices keep working as they do today, with no cap, unless the owner decides otherwise.

### 2. A per-voice editor note

- Add an optional `editorNote` to each voice. The editor prompt (`editorPrompt()` in `storyPrompts.ts`) shows it right after the voice's name.
- When a voice has an editor note, the three "say every reason" lines change to: "Say a reason only where a child needs it to follow the plot, and say it once. Don't explain jokes, small details or things the pictures show."
- The test reader's missing reasons then count as major only when the plot can't be followed.
- **Proposed note for Big-hearted adventures:** "This voice is simple, warm and fun. Keep pages short. Flag a missing reason only if a child could not follow what happens. Do not ask for reasons behind jokes, funny details, make-believe rules or a character's feelings that the story already shows."
- Voices without a note keep today's wording exactly.

### 3. Tests

- A unit test for `proseProblems()`: it counts words the way the verse check does and flags only pages over the cap.
- A voices test: any voice with `maxWordsPerPage` sets all three reading levels.
- A prompt test: `editorPrompt()` includes the editor note when a voice has one, and keeps today's wording for every other voice.

## Cost and Risk

- **Cost:** no extra cost per book in the normal case. A book with long pages gets one extra small redraft call, as verse books already do.
- **Risk:** with fewer reasons, a story could become harder to follow. The test reader still flags real plot gaps, so that safety net stays.
- **Check after building:** sample two or three stories (about $1.50) and compare them with the approved example before going live.

## What Changes in the App (Summary)

| File | Change |
| --- | --- |
| `lib/schemas/voices.ts` | Add optional `maxWordsPerPage` and `editorNote` to `Voice`; set both for the new voice |
| `lib/schemas/storyText.ts` | Add `proseProblems()` |
| `lib/providers/anthropic/story.ts` | Run `proseProblems()` as a redraft check, where the verse check runs |
| `lib/providers/anthropic/storyPrompts.ts` | Put the word cap in `readingRule()`, the editor note in `editorPrompt()`, and the softer reason wording when a voice has a note |
| `tests/` | The three tests above |
