# Dog and Child Stories: Where They Fit

The owner asked for a way to make a story about the family's dog and a child.

## What the App Does Today

- A child profile can hold one pet: a name and a type (for example "Biscuit", "dog"). See `lib/schemas/child.ts`.
- Any book can include the pet if the parent turns on "include pet" (`includePet` in `lib/schemas/book.ts`). The writer is told to give the pet "a real part" (`lib/providers/anthropic/storyPrompts.ts`).
- The pet is always a side character. There is no photo or description of how the pet looks (breed, color, size), so pictures can't match the real dog.
- Base stories have family parts for a grown-up, an older child and a younger child, but none for a pet. No base story is built around a pet.

## Where It Could Fit (for the owner to decide; not built)

1. **Base stories that star the dog and the child together**, in this voice or any other. These would only be offered when the child's profile has a dog (or the wizard asks for one).
2. **A pet part in every base story's family parts**, so the dog has a planned role whenever a parent includes it, not an improvised one.
3. **The dog's looks:** a photo or a short description (breed, color, size, markings), so the dog looks the same on every page and like the real dog.

## Likely App Changes (for to-build.md later)

- Theme schema: add `pet` to `familyParts`, and a flag on a starter that it needs a pet (`needsPet: true`).
- Child profile: add pet looks (description and/or photo) next to `petName` and `petType`.
- Wizard: show the dog stories only when a dog is set up, or ask for the dog's details.
- Prompts: when a starter needs a pet, the pet becomes a co-lead, not an extra.
