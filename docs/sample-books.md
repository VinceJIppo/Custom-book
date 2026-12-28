# Sample books

Every story gets one full sample book, starring made-up people, that anyone can read before buying. An admin makes, looks over and publishes each one on the live site.

## Making one

1. Open `/admin/samples` and choose a story. One whose people are chosen has a **Make sample** button with its estimated cost.
2. Press it once. The worker draws the people from words, then makes the whole book the way a customer's is made (the same writer, checks and pictures). Nobody has to approve the words. The page shows each step, and admins get one email when it is finished or if it stops.
3. If it stops, **Try again** carries on from where it was. **Start over** makes a new one from nothing, and costs the same again.
4. Page through the finished book. **Change words or pictures** under it saves new words or draws a page or the cover again.
5. **Publish sample** puts a copy of the book, as it is then, at `/examples/<story id>`. The homepage, the examples page, the story picker and the sitemap link to it within about a minute.

Changes made afterwards, or starting over, don't touch the published copy until it is published again. **Take it down** removes it and its links. A story with no published sample shows customers nothing, and shows admins a placeholder with its real cover picture and page count (`lib/samplePlaceholders.ts`).

## Choosing the people for another story

Add the story to `SAMPLE_PEOPLE` in `lib/samples/people.ts`: its star, a co-star if the story has a part for one, and a dedication. The button then appears. `tests/samples.test.ts` checks that no name clashes with the story's own characters and that the descriptions fit.

- **People must be made up.** The privacy page promises that customers' photos and books are never used as examples. They are drawn only from the words in that file.
- A star is a child of 1 or older for now. A newborn's story needs a baby's look, which isn't supported yet.

## How it works

- Everything belongs to one internal account, `samples@storystar.invalid` (`lib/samples/account.ts`), made on first use. Nobody can sign in to it, it is never emailed and it isn't a customer. What it costs is recorded with the admins' own use, so the daily spending alerts count it.
- `lib/samples/make.ts` is the worker's job (`sample.make`). It runs as short steps that can stop and run again without drawing anyone or starting a book twice.
- `lib/samples/publish.ts` copies the book (`SampleBook`) and its pictures, as small WebP files under `samples/<story id>/<version>/`. `/samples/<story id>/<version>/<file>` gives out only the pictures of the version that is public now.
