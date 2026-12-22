/**
 * The contact page's "What can we help with?" choices. Each one sets the request's priority
 * (the parent never picks one) and what the short form asks for. Order = how often parents
 * need each one, most common first. See the contact page plan for the triage rules.
 */
export const SUPPORT_CATEGORIES = ["where", "damaged", "changes", "billing", "account", "privacy", "safety", "other"] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** P0 is the most urgent. */
export type SupportPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export interface CategoryInfo {
  /** The choice as the parent sees it. */
  label: string;
  /** One line under the choice. */
  hint: string;
  /** Short tag for the support email subject and the admin inbox. */
  tag: string;
  priority: SupportPriority;
  /** The form offers the parent's orders or books to pick from (signed in). */
  asks: { order?: "required" | "optional"; book?: boolean; pages?: boolean; photos?: boolean; kind?: { name: string; label: string; options: Array<{ value: string; label: string }> } };
  /** The form's message prompt. */
  prompt: string;
}

export const CATEGORIES: Record<SupportCategory, CategoryInfo> = {
  where: {
    label: "Where is my order?",
    hint: "Tracking, arrival dates, delays or a wrong address",
    tag: "Where",
    priority: "P3",
    asks: {
      order: "required",
      kind: {
        name: "where",
        label: "What is it about?",
        options: [
          { value: "status", label: "Where it is or when it arrives" },
          { value: "address", label: "A mistake in the address" },
        ],
      },
    },
    prompt: "What would you like to know about this order?",
  },
  damaged: {
    label: "My book arrived damaged or misprinted",
    hint: "Bent, torn, a printing fault or the wrong book",
    tag: "Damaged",
    priority: "P2",
    asks: {
      order: "required",
      photos: true,
      kind: {
        name: "problem",
        label: "What happened?",
        options: [
          { value: "damaged", label: "It was damaged on the way" },
          { value: "print", label: "There is a printing or binding fault" },
          { value: "wrong", label: "The wrong book or something missing" },
        ],
      },
    },
    prompt: "Tell us what is wrong, and which pages if it's inside the book.",
  },
  changes: {
    label: "A change to my book's story or pictures",
    hint: "Words, names, faces or a page to redraw",
    tag: "Changes",
    priority: "P3",
    asks: { book: true, pages: true },
    prompt: "What would you like changed?",
  },
  billing: {
    label: "Payments and credits",
    hint: "Charges, refunds and your credit balance",
    tag: "Billing",
    priority: "P2",
    asks: {
      order: "optional",
      kind: {
        name: "billing",
        label: "What is it about?",
        options: [
          { value: "twice", label: "I was charged twice" },
          // A paid order can't be cancelled (Terms section 12); the value keeps its first name for saved requests.
          { value: "cancel", label: "A mistake in an order I just paid for" },
          { value: "refund", label: "A refund" },
          { value: "credits", label: "My credits" },
          { value: "other", label: "Something else" },
        ],
      },
    },
    prompt: "Tell us what happened. Please include the date and amount of any charge, but never a card number.",
  },
  account: {
    label: "Signing in or my account",
    hint: "Sign-in links, account approval and details",
    tag: "Account",
    priority: "P3",
    asks: {},
    prompt: "What is going wrong?",
  },
  privacy: {
    label: "Privacy or deleting my data",
    hint: "Remove photos, a child or your account, or ask for a copy",
    tag: "Privacy",
    priority: "P1",
    asks: {
      kind: {
        name: "privacy",
        label: "What would you like?",
        options: [
          { value: "photos", label: "Delete photos" },
          { value: "child", label: "Delete a child or a book" },
          { value: "account", label: "Delete my account" },
          { value: "copy", label: "A copy of my data" },
          { value: "other", label: "Something else" },
        ],
      },
    },
    prompt: "Tell us what you would like us to do.",
  },
  safety: {
    label: "Something in a book worries me",
    hint: "Anything unsafe or inappropriate. We look at these first.",
    tag: "Safety",
    priority: "P0",
    asks: { book: true, pages: true },
    prompt: "What did you see, and where?",
  },
  other: {
    label: "Something else",
    hint: "Ideas, partnerships, press or anything not listed",
    tag: "Other",
    priority: "P4",
    asks: {},
    prompt: "How can we help?",
  },
};

export function isCategory(v: unknown): v is SupportCategory {
  return typeof v === "string" && (SUPPORT_CATEGORIES as readonly string[]).includes(v);
}

export const PRIORITY_LABELS: Record<SupportPriority, string> = {
  P0: "P0 Safety",
  P1: "P1 Urgent",
  P2: "P2 Order problem",
  P3: "P3 Help",
  P4: "P4 Other",
};

export const SUPPORT_STATUSES = ["new", "waiting_on_parent", "waiting_on_lulu", "resolved"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];
export const STATUS_LABELS: Record<SupportStatus, string> = {
  new: "Waiting on us",
  waiting_on_parent: "Waiting on the parent",
  waiting_on_lulu: "Waiting on Lulu",
  resolved: "Resolved",
};
