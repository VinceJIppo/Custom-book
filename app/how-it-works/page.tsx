import { publicMetadata } from "@/lib/shareMeta";
import { getOptionalUser } from "@/lib/auth";
import { sampleHrefs } from "@/lib/samples";
import { previewsForAll } from "@/lib/books/preview";
import { Landing } from "@/components/Landing";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata("/how-it-works", "How it works | StoryStar", `From one photo to a hardcover picture book: add a photo, pick a story, ${previewsForAll() ? "see the cover and first pages" : "buy the book"}, then read and change every page before it is printed.`);

/**
 * How StoryStar works, for everyone: the home page a visitor sees ("/" shows a signed-in parent
 * their books and characters instead). Links come here at #how, the steps from photo to book.
 */
export default async function HowItWorks() {
  const user = await getOptionalUser();
  return <Landing signedIn={!!user} startHref={user ? "/books/new" : "/signin"} firstPages={previewsForAll()} samples={await sampleHrefs()} />;
}
