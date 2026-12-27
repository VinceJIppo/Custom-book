import Link from "next/link";
import { DISPUTED } from "@/lib/books/paid";

/** Why nothing can be done with a book whose payment the bank is disputing, and where to write if that's a mistake. */
export function Disputed({ bookId }: { bookId: string }) {
  return (
    <>
      {DISPUTED} If that&apos;s a mistake,{" "}
      <Link href={`/contact?topic=billing&book=${bookId}#help`} className="ss-link">
        write to us
      </Link>
      .
    </>
  );
}
