import { PageSkeleton } from "@/components/PageSkeleton";

/** The family form while it is made on the server. It has no back link above its heading, so neither does this. */
export default function Loading() {
  return <PageSkeleton shape="form" back={false} />;
}
