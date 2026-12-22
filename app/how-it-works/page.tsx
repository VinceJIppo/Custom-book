import { getOptionalUser } from "@/lib/auth";
import { Landing } from "@/components/Landing";

export const dynamic = "force-dynamic";
export const metadata = { title: "How it works | StoryStar" };

/**
 * How StoryStar works, for everyone: the home page a visitor sees ("/" shows a signed-in parent
 * their books and characters instead). Links come here at #how, the steps from photo to book.
 */
export default async function HowItWorks() {
  const user = await getOptionalUser();
  return <Landing signedIn={!!user} startHref={user ? "/books/new" : "/signin"} />;
}
