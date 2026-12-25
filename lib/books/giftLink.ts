/**
 * The address of a digital gift (lib/books/gift.ts): /gift/ and a random key nobody can guess. Whoever
 * has the address can read the book, so it is treated like a password: our logs and the reports on
 * /admin/health never keep the key (hideGiftKey). No imports here, so the browser and the server's
 * request log can both use it.
 */

/** 18 random bytes as 24 letters, digits, dashes and underscores. */
export const GIFT_KEY = /^[A-Za-z0-9_-]{24}$/;

export const giftPath = (key: string) => `/gift/${key}`;

/** A path as our logs may keep it: a gift's key is left out. */
export const hideGiftKey = (path: string) => path.replace(/^(\/gift\/)[^/?#]+/, "$1[key]");
