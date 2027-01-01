/**
 * Room each Claude call gets for its answer and its thinking (max_tokens). Only what is used is
 * billed, but a cut-off answer uses all of it, so the cost ceilings (lib/cost/ceiling.ts) always
 * leave room for one full try at these on top of the work's usual cost: the usual retry after a
 * cut-off answer still happens.
 */
export const MAX_TOKENS = {
  /** The title, cover and first pages of a book that isn't bought yet: short, and quick on purpose. */
  opening: 16_000,
  outline: 48_000,
  setup: 16_000,
  manuscript: 48_000,
  blindReader: 16_000,
  lastRead: 16_000,
  editor: 24_000,
  patch: 32_000,
  fullRewrite: 48_000,
  verse: 48_000,
  artDirection: 64_000,
  /** The picture plan read against the words: a short list of problems, then only the scenes that had one. */
  planRead: 10_000,
  planRepair: 16_000,
  revisePages: 32_000,
  revise: 8_000,
  describeCharacter: 8_000,
  draftTheme: 16_000,
  /** The story maker: three short cards, and an outline with its whole story file (or a round of changes to one). */
  suggestStories: 8_000,
  planStory: 32_000,
  /** The picture and photo checks. At 4,000 a careful check could be cut off before answering. */
  check: 8_000,
  /** The whole-book check (every story page at once): room for careful thinking over up to 32 pictures. */
  bookCheck: 24_000,
  moderation: 2_000,
} as const;

/**
 * The largest call the book.pages step makes: the words and their edits and, when parents don't
 * read the story first, the picture plans.
 */
export const LARGEST_PAGES_CALL = Math.max(MAX_TOKENS.manuscript, MAX_TOKENS.fullRewrite, MAX_TOKENS.verse, MAX_TOKENS.patch, MAX_TOKENS.editor, MAX_TOKENS.artDirection);

/**
 * High-side input of each call that runs under a cost ceiling: its instructions, the plan and the
 * story so far, and any pictures. With MAX_TOKENS it prices one full try (lib/cost/ceiling.ts).
 */
export const INPUT_TOKENS = {
  opening: 12_000,
  outline: 6_000,
  /** The largest book.pages call: the plan, up to 32 pages and the editor's notes. */
  pages: 20_000,
  artDirection: 16_000,
  revisePages: 12_000,
  revise: 6_000,
  describeCharacter: 4_000,
  draftTheme: 4_000,
  /** The story maker: the voice's guide and the cards shown so far, and the rules with the whole story as it stands. */
  suggestStories: 6_000,
  planStory: 15_000,
  /** A vision check: two pictures (the sheet and the page) and the prompt. */
  check: 6_000,
  /** The whole-book check at 32 pages: the pictures (about 17,000), the words (about 7,000), the plans (about 6,000), up to 4 place pictures (about 2,500) and the instructions. */
  bookCheck: 40_000,
  /** A word check: up to 8,000 characters and the instructions. */
  moderation: 4_000,
} as const;
