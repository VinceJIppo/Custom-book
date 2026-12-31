"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getOptionalUser } from "@/lib/auth";
import { isApproved } from "@/lib/accounts/mode";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";
import { createSupportRequest } from "@/lib/support/service";
import { clientIpFrom } from "@/lib/support/clientIp";

export interface ContactFormState {
  message?: string;
  errors?: Record<string, string>;
}

const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : undefined;
};

/** The network address of the visitor, for rate limiting only (see clientIpFrom). */
async function clientIp() {
  return clientIpFrom(await headers());
}

export async function sendContactAction(_prev: ContactFormState | null, fd: FormData): Promise<ContactFormState> {
  const user = await getOptionalUser();
  const photos: Buffer[] = [];
  for (const f of fd.getAll("photos")) {
    if (f instanceof File && f.size > 0) photos.push(await sentPhotoBytes(f));
  }
  const res = await createSupportRequest({
    user: user ? { id: user.id, email: user.email, approved: isApproved(user) } : null,
    category: text(fd, "category") ?? "",
    message: text(fd, "message") ?? "",
    email: text(fd, "email"),
    name: text(fd, "name"),
    orderId: text(fd, "orderId") || undefined,
    bookId: text(fd, "bookId") || undefined,
    orderNumber: text(fd, "orderNumber"),
    pages: text(fd, "pages"),
    kind: text(fd, "kind"),
    photos,
    fromPath: text(fd, "fromPath"),
    errorRef: text(fd, "errorRef"),
    ip: await clientIp(),
    honeypot: text(fd, "website"),
    turnstileToken: text(fd, "cf-turnstile-response"),
  });
  if (!res.ok) return { message: res.message, errors: res.errors };
  redirect(res.reference ? `/contact/sent?ref=${encodeURIComponent(res.reference)}` : "/contact/sent");
}
