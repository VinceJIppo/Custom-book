# The Prompt

Paste everything in the box into a new session on this repository. If that session ever stops early, paste the same thing into a new one: it carries on from where it was.

```text
Fix my StoryStar stories so they make sense, in the words and in the pictures, and set up a way to add new stories that does not bring the same problems back.

Work through this from start to finish on your own. Do not ask me anything: no questions, no approvals, no check-ins. When something is unclear, take the safer, cheaper choice that can be undone, write it down, and carry on. Use workflows and helper agents whenever they make the work better or faster.

Start here: run `git fetch origin`. If `origin/claude/story-reliability` exists, work on it and read `workshop/story-reliability/STATUS.md` first. If not, create `claude/story-reliability` from `origin/claude/voice-workshop`. Then read `workshop/story-reliability/PLAYBOOK.md` and follow it. I approved that playbook. It has the causes found so far, the fixes in order, the tests, the pass marks and the money plan.

What I want at the end:
1. All 20 live stories tested with the real writer and the real painter, and fixed until they pass the playbook's marks. A story that still fails after three tries is set aside with a plain reason.
2. The causes fixed in the app, not just in one book: approved page plans, fixed pictures the painter copies, yes or no questions each hard picture must pass, and a last read of the finished words.
3. One command that tests a new story before parents can see it, and a rule that blocks any story without a passing result.
4. The fixes live on my site.

You have my permission, now and for this whole job, to:
- spend up to $50 in total on StoryStar's own AI accounts (Anthropic and Google). Stop starting paid work at $47. Write each cost in the ledger before you spend it.
- commit and push to `claude/story-reliability` and `claude/story-results`.
- add the GitHub test job from the playbook and use the keys already saved in the repository's secrets.
- write the page plans for my stories yourself, keeping each story's title, characters, idea and ending.
- push to my live branch, `claude/storystar-picture-books-9kaqq8`, at most four times (undoing one does not count), only after every test passes, and only with stories and fixes that passed. Check the site after each one, and undo it at once if the site is not healthy.
- hide a story from parents only if it could show something unsafe for a child and you cannot fix it.

Never do these, even if it would help:
- spend past $50, or buy or sign up for anything
- change the words I approved for The Littlest Hat
- touch prices, orders, payments, printing, emails, customers or their books, legal pages or the home page
- delete data, force push, or undo another session's work
- use a real child, real family or real photo in a test, or put a key or my details in the repository, which is public
- report a practice run as a real one, lower a pass mark or soften a question to get a pass, or skip a test

Save your progress to `STATUS.md` and push after every finished plan, fix, paid batch and story, so nothing is lost if you are cut off. If a key does not work, do everything that can be done without it and tell me plainly what was not tested.

Finish with a short report I can read on my phone: what changed for parents, a table of the 20 stories (passed, set aside, hidden or not fully tested, and why), what you spent, what you could not test, and the few things only I can do. Send me before and after pictures of the five hardest pages.
```

## Before You Paste It

1. **The writer's key.** On GitHub, open this repository, then Settings, Secrets and variables, Actions. `STORYSTAR_ANTHROPIC_API_KEY` should be in the list. If you deleted it, add it again. Without it the words cannot be tested for real.
2. **Optional: one whole book.** Add your Google picture key in the same place as `STORYSTAR_GEMINI_API_KEY`. Then one book can be made for real from its first word to its cover. Without it, the session paints the pages itself.
3. **Optional: a firm stop.** The $50 limit is kept by the session ($11 for painting) and by the test job ($36). For a stop on the writer that nobody can pass, use a separate Anthropic key with its own limit of $37.

The $50 is for StoryStar's own AI accounts. The coding session also uses your Claude plan, and this is a long job.
