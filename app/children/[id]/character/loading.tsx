import { PageSkeleton } from "@/components/PageSkeleton";

/** Shown at once while a person's page is made on the server: the shape of their character and photos. */
export default function Loading() {
  return <PageSkeleton shape="person" />;
}
