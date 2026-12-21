import { PageSkeleton } from "@/components/PageSkeleton";

/** Shown at once while a book's page is made on the server: the shape of its title and flipbook. */
export default function Loading() {
  return <PageSkeleton shape="book" />;
}
