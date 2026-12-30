/**
 * The emails about testers' feedback: to the support inbox when a tester reports a problem, and back to the people who
 * raised something once an admin marks it as fixed. They hold the words only. Screenshots, and the copies of a book
 * or a drawing, never leave the site.
 */
import { emailAdmins } from "../adminMail";
import { canEmail } from "../books/notify";
import { getConfig } from "../config";
import { db } from "../db";
import { brandedHtml, type EmailLine } from "../email/layout";
import { errorMessage, log } from "../log";
import { getEmailProvider } from "../providers/registry";
import { supportInbox } from "../support/service";
import { aboutOf, aboutPage, FIXED_NOTE_MAX, gist, isQuestion, sourceLabel, whereOf } from "./rules";
import type { FeedbackWithRepeats, ShownFeedback } from "./service";

const site = () => getConfig().APP_URL.replace(/\/$/, "");

/**
 * Tells the support inbox that a tester reported a problem, or answered whether anything looks wrong in the
 * pictures (which may be that nothing does), in the tester's words. A reply goes to the tester. Best effort: it is
 * on the Feedback page either way.
 */
export async function emailProblem(id: string) {
  const f = await db.feedback.findUnique({ where: { id }, include: { user: { select: { email: true } }, book: { select: { title: true } }, order: { select: { bookTitle: true } } } });
  if (!f?.user) return;
  const shots = (f.photoKeys as string[]).length;
  const canReply = canEmail(f.user.email);
  const about = aboutOf(f);
  const where = whereOf(f);
  const asked = isQuestion(f.source) ? sourceLabel(f.source) : null;
  const facts = [
    `From: ${f.user.email}`,
    `About: ${about}`,
    ...(where ? [`Page: ${where}`] : []),
    ...(f.device ? [`Using: ${f.device}`] : []),
    ...(shots ? [`${shots === 1 ? "1 screenshot" : `${shots} screenshots`}, which you can see on its page`] : []),
  ];
  const how = canReply ? "Reply to this email to answer them. When it's fixed, set its status to Fixed and we can tell them for you." : "When it's fixed, set its status to Fixed.";
  const link = `${site()}/admin/feedback/${f.id}`;
  await emailAdmins(
    (to) => ({
      subject: `[StoryStar] ${asked ? "A tester answered about" : "A tester reported a problem:"} ${about.toLowerCase()}`,
      text: [...(asked ? [asked] : []), f.message, facts.join("\n"), how, link].join("\n\n"),
      html: brandedHtml({
        preheader: gist(f.message, 120),
        eyebrow: "Feedback",
        heading: asked ? "A tester answered a question" : "A tester reported a problem",
        lines: [...(asked ? [{ text: asked, strong: true }] : []), f.message, { text: facts.join("\n"), muted: true }],
        button: { label: "Open the feedback", href: link },
        after: [{ text: how, muted: true }],
      }),
      ...(canReply ? { replyTo: f.user!.email } : {}),
      idempotencyKey: `feedback-problem-${f.id}-${to}`,
    }),
    "Feedback problem",
    { feedbackId: f.id },
    supportInbox(),
  );
}

/** Someone who raised it and hasn't heard that it is fixed: what they said (first), and all of theirs it is counted with. */
export interface Waiting {
  email: string;
  tester: boolean;
  said: ShownFeedback;
  ids: string[];
}

/** Everyone to tell once it is fixed, each of them once however often they said it. Only people with an account. */
export function waitingToHear(f: FeedbackWithRepeats): Waiting[] {
  const people = new Map<string, ShownFeedback[]>();
  for (const one of [f, ...f.repeats]) if (one.userId && one.user && canEmail(one.user.email)) people.set(one.userId, [...(people.get(one.userId) ?? []), one]);
  return [...people.values()].filter((said) => !said.some((s) => s.fixedToldAt)).map((said) => ({ email: said[0].user!.email, tester: !!said[0].user!.testerAt, said: said[0], ids: said.map((s) => s.id) }));
}

/** A book they already have can't change, so a fix to how books are made is told as that. */
const NEW_BOOKS = "We fixed what caused it, thanks to you. It helps the books you make from now on, and any you already have stay as they are.";
const FIXED: Record<string, { subject: string; heading: string; line: string }> = {
  problem: { subject: "We fixed what you told us about", heading: "We fixed it", line: "It's fixed now, thanks to you." },
  confusing: { subject: "We fixed what you told us about", heading: "We fixed it", line: "We've made it clearer, thanks to you." },
  idea: { subject: "We used your idea", heading: "We used your idea", line: "It's on StoryStar now, thanks to you." },
};

/** What they said was about a sample book, which is everyone's to read and can be changed. */
const sampleOf = (f: ShownFeedback) => aboutPage(f.path).sampleOf ?? null;
const ofSample = (f: ShownFeedback) => !!sampleOf(f) || (!!f.book && f.book.userId !== f.userId);

/** Where the button goes: the sample, or their own book or order while it is still there, or else their bookshelf. */
function lookAt(f: ShownFeedback): { label: string; href: string } {
  if (sampleOf(f)) return { label: "Open the sample", href: `${site()}/examples/${sampleOf(f)}` };
  if (f.book && !ofSample(f)) return { label: "Open your book", href: `${site()}/books/${f.book.id}` };
  if (f.order) return { label: "Open your order", href: `${site()}/orders/${f.order.id}` };
  return { label: "Open StoryStar", href: site() };
}

/**
 * Emails everyone still waiting to hear that it is fixed, with the admin's own line if there is one, which is kept
 * with what each of them said. Each is marked first, so two presses at once tell them once, and unmarked again if
 * the email didn't go.
 */
export async function tellFixed(f: FeedbackWithRepeats, note: string): Promise<{ told: number; missed: number }> {
  const people = f.status === "fixed" && !f.sameAsId ? waitingToHear(f) : [];
  const count = { told: 0, missed: 0 };
  if (!people.length) return count;
  const added = note.trim().slice(0, FIXED_NOTE_MAX);
  for (const { email, tester, said, ids } of people) {
    const at = new Date();
    const mine = await db.feedback.updateMany({ where: { id: { in: ids }, status: "fixed", fixedToldAt: null }, data: { fixedToldAt: at, fixedNote: added } });
    if (!mine.count) continue;
    try {
      await sendFixed(email, tester, said, added, at);
      count.told += 1;
    } catch (err) {
      count.missed += 1;
      log.warn("Couldn't tell a tester that something is fixed", { feedbackId: said.id, err: errorMessage(err) });
      await db.feedback.updateMany({ where: { id: { in: ids }, fixedToldAt: at }, data: { fixedToldAt: null } });
    }
  }
  return count;
}

async function sendFixed(to: string, tester: boolean, said: ShownFeedback, added: string, at: Date) {
  const words = FIXED[said.kind] ?? FIXED.problem;
  const newBooks = said.about !== "site" && words !== FIXED.idea && !ofSample(said);
  const line = newBooks ? NEW_BOOKS : words.line;
  const replyTo = supportInbox()[0];
  const lines: EmailLine[] = [
    // What an admin wrote down for them may not be how they put it.
    { text: said.source === "admin" ? "Thank you for telling us what you thought of StoryStar." : `You told us: "${gist(said.message, 300)}"` },
    { text: line },
    { text: added },
    { text: tester ? "If anything still isn't right, press Send feedback and tell us." : replyTo ? "If anything still isn't right, just reply to this email." : "" },
  ].filter((l) => l.text);
  // Not to the book that stays as it is.
  const button = newBooks ? { label: "Open StoryStar", href: site() } : lookAt(said);
  await getEmailProvider().send({
    to,
    subject: words.subject,
    text: [...lines.map((l) => l.text), button.href].join("\n\n"),
    html: brandedHtml({ preheader: line, eyebrow: "Your feedback", heading: words.heading, lines, button, signoff: true }),
    ...(replyTo ? { replyTo } : {}),
    idempotencyKey: `feedback-fixed-${said.id}-${at.getTime()}`,
  });
}
