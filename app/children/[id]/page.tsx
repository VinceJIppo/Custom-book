import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * A person's page is their character page (their drawings, their books, and editing or deleting
 * them), so there is one stop instead of two. Old links and bookmarks to /children/{id} land there.
 */
export default async function ChildPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ deleteError?: string }> }) {
  const { id } = await params;
  const { deleteError } = await searchParams;
  redirect(`/children/${encodeURIComponent(id)}/character${deleteError ? "?deleteError=1" : ""}`);
}
