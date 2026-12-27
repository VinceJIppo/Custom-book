# Sample books

Every story gets one full sample book that anyone can read before buying.

- **See them all:** `/admin/samples` (admins only). A story with no sample yet shows a placeholder with its real cover picture and page count (`lib/samplePlaceholders.ts`).
- **Finish one:** save `public/samples/<story id>/book.json` (a `BookView`, see `lib/books/viewTypes.ts`) with its pictures beside it, linked as `/samples/<story id>/<file>`. The placeholder goes away, and links to `/examples/<story id>` appear on the homepage, the examples page and the story picker. `tests/samples.test.ts` checks each one.
- **Script:** `npm run sample-books` makes a sample with the app's own pipeline. It costs money, needs working AI keys and only runs on a local database. So far only `lumas-glow` has a hero in its `HEROES` list. No full run has been completed yet.
- **Heroes must be made up.** The privacy page promises that customers' photos and books are never used as examples.
