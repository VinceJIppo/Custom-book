# Run the Three Test Stories

**Status on 2026-12-23:** run twice, for $3.67 in all. The stories are in `results/`, in each run's `read-the-stories.md`, with the findings in `notes.md` beside it.

**Why GitHub runs it.** The test uses StoryStar's own writer, with StoryStar's own key. Cloud sessions refuse a key that belongs to a different Claude account from the one running the session, so all three stories were turned away before a word was written. A new key doesn't help. So GitHub runs the test.

**What it costs.** About $3.20 for all three. That is an estimate, not a limit: past stories cost $0.67 to $1.07 each. A spending limit on the key itself, in the Claude Console, is the only hard limit. No pictures are drawn.

## The Way We Chose: GitHub Runs It

`.github/workflows/story-test.yml` does the whole test. It checks the key first, for free, and it only starts when `run-number.txt` in this folder is changed on the `claude/voice-workshop` branch. A story already saved is never paid for twice: running the same number again writes only what is missing.

1. The owner adds the key once, in a phone or computer browser: the repository on github.com, Settings, Secrets and variables, Actions, New repository secret. Name: `STORYSTAR_ANTHROPIC_API_KEY`. Never paste a key into a chat or a file.
2. Claude puts the next number in `run-number.txt` and pushes it. A second line, such as `b c`, picks the stories.
3. The stories arrive in `results/run-<number>/` on the workshop branch.
4. If one story fails, press Re-run on the run's page. It pays only for the missing one. If the step that saves the stories is the one that failed, don't press Re-run: take the stories from the run's `test-stories` file instead.
5. When the test is over, the owner deletes the secret, and Claude deletes the workflow.

**This repository is public.** Anyone can read the run's log and the finished stories. Nobody can read the key: GitHub hides it, and never gives it to a copy of the project made by someone else.

## Another Way: Your Own Computer

Open this project in Claude Code on your own computer (not a cloud session) and ask it to follow this page. StoryStar's writer key must be in the project's `.env.local` file as `ANTHROPIC_API_KEY`. Add it to the file yourself.

## The Commands

Once: `npm install`, then `npm run db:push`.

Then these three, or all of them at once with `bash workshop/story-maker/phase-1/run-test.sh <folder>`.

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
