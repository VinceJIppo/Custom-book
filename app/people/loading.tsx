import { PageSkeleton } from "@/components/PageSkeleton";

/** Shown at once while a grown-up's edit form is made on the server (the family form has its own, in new/). */
export default function Loading() {
  return <PageSkeleton shape="form" />;
}
