# Run the Three Test Stories

**Status on 2026-12-22:** not run yet. No money was spent.

**Why it waits.** The test uses StoryStar's own writer, with StoryStar's own key. Cloud sessions now refuse a key that belongs to a different Claude account from the one running the session, so all three stories were turned away before a word was written. It has to run on your own computer instead.

**What it costs.** About $3.20 for all three. No pictures are drawn.

## The Easy Way

Open this project in Claude Code on your own computer (not a cloud session) and say:

> Get the latest `claude/voice-workshop` branch and follow workshop/story-maker/phase-1/run-the-test.md

StoryStar's writer key must be in the project's `.env.local` file as `ANTHROPIC_API_KEY`. Add it to the file yourself. Never paste a key into a chat.

## The Commands

Once: `npm install`, then `npm run db:push`.

Then these three. They can run at the same time.

```
npm run sample-stories -- --stories telling-the-moon:telling-the-moon --siblings "Oliver:3:he" --grownup "Mom:Mama:she" --json story-lab/moon-a-today.json
npm run sample-stories -- --file workshop/story-maker/phase-1/telling-the-moon-planned.json --siblings "Oliver:3:he" --grownup "Mom:Mama:she" --json story-lab/moon-b-planned.json
npm run sample-stories -- --file workshop/story-maker/phase-1/telling-the-moon-planned.json --hero Nora --age 3 --pronouns she --siblings "" --grownup "Mom:Mama:she" --json story-lab/moon-c-age3.json
```

If a story comes back in seconds and costs nothing, the key was not found and the practice writer was used. Fix the key and run it again. That story does not count.

## What to Look For

1. **Order.** In the two outlined stories, does each page do what its line in `telling-the-moon-20.md` says, with nothing important missing? At age 3, only the optional try may go.
2. **The secret.** Does nothing say or hint that the moon is getting thinner before page 16?
3. **Nora.** Is she always "she", with no brother and no "his" left over from the samples?
4. **The real question.** Read the first two aloud. Is the outlined one better?

If the outlined story is not better, fix the writer before building any story maker screens. That is the stopping point agreed in `build-plan.md`.
