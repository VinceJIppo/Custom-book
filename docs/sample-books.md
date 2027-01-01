# Sample books

Every story gets one full sample book, starring made-up people, that anyone can read before buying. An admin makes, looks over and publishes each one on the live site.

## Making one

1. Open `/admin/samples` and choose a story. One whose people are chosen has a **Make sample** button with its estimated cost.
2. Press it once. The worker draws the people from words, then writes the story the way a customer's is written. The page shows each step.
3. Admins get an email when the story is ready to read. **Read story** opens the same screen a customer reads theirs on: change any words, ask for a rewrite of some pages or the whole story, then press **Draw the pictures**. Nothing is painted before that. Another email comes when the book is finished, or if it stops.
4. If it stops, **Try again** carries on from where it was. **Start over** makes a new one from nothing, and costs the same again.
5. Page through the finished book. **Edit pages** opens a customer's own editing pages: the title and cover words, and each page's words, picture, layout, order and history. **Redraw the cover** is beside it, and admins can redraw the whole book from the editing page.
6. **Publish sample** puts a copy of the book, as it is then, at `/examples/<story id>`. The homepage, the examples page and the sitemap link to it within about a minute, and where a parent starts a book, its story's card gets a **Read a sample** button that opens the whole book over the form (`components/SampleReader.tsx`). If a picture was flagged by the checks, the first press only says which pages to look at, and **Publish anyway** publishes them as they are.

Changes made afterwards, or starting over, don't touch the published copy until it is published again. **Take it down** removes it and its links. A story with no published sample shows customers nothing, and shows admins a placeholder with its real cover picture and page count (`lib/samplePlaceholders.ts`).

## Making the rest at once

While two or more stories have their people chosen and were never made, `/admin/samples` shows **Make all samples** with what they cost together, and a box to draw the pictures overnight for less. These go straight on to their pictures without waiting to be read: read each one when it is finished, and change what needs it with **Edit pages**. Customers' books always go before them in the queue. A page or cover you ask to be drawn again on one sample goes ahead of the others.

## Choosing the people for another story

Add the story to `SAMPLE_PEOPLE` in `lib/samples/people.ts`: its star, a co-star if the story has a part for one, and a dedication. The button then appears. Keep the cast small, because the story brings characters of its own. The stories made for a newborn, a pet or a grandparent star one. `tests/samples.test.ts` checks that no name clashes with the story's own characters and that the descriptions fit.

- **People must be made up.** The privacy page promises that customers' photos and books are never used as examples. They are drawn only from the words in that file.
- Dress them for the story's first page, at home if it starts there. The words add coats, mittens and helmets when they are needed.
- A newborn star has `age: 0`, a `baby` look (the same choices a parent makes) and `look: babyLookText(...)` made from it. A pet star has a `species`, and a grandparent star a `relationship`.

## How it works

- Everything belongs to one internal account, `samples@storystar.invalid` (`lib/samples/account.ts`), made on first use. Nobody can sign in to it, it is never emailed and it isn't a customer. What it costs is recorded with the admins' own use, so the daily spending alerts count it.
- `lib/samples/make.ts` is the worker's job (`sample.make`). It runs as short steps that can stop and run again without drawing anyone or starting a book twice.
- `lib/samples/editor.ts` lets an admin open and change a story's sample on a customer's book pages (`/books/<id>`). Everything there is looked up and changed as the samples account, so no page or form can reach a customer's book.
- `lib/samples/publish.ts` copies the book (`SampleBook`) and its pictures, as small WebP files under `samples/<story id>/<version>/`. `/samples/<story id>/<version>/<file>` gives out only the pictures of the version that is public now.
