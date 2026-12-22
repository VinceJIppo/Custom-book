import { NextResponse, type NextRequest } from "next/server";
import { NEXT_PATH_HEADER } from "@/lib/auth/next";

/**
 * Every request it lets through carries NEXT_PATH_HEADER: the path and query asked for, so a page
 * that needs an account can send a signed-out visitor to /signin?next=<this page> and sign-in can
 * bring them back (lib/auth/next.ts). It is always set here, so a value a browser sent is replaced.
 *
 * When PUBLIC_BASE_URL is set (e.g. a tunnel so Lulu can download print
 * files), requests arriving on that public host may ONLY fetch signed PDFs or
 * POST signed webhooks (each webhook verifies its own signature).
 * Everything else (the app, photos, page images) answers 404 there, because
 * single-user mode has no sign-in. Requests on APP_URL (your own machine) are
 * untouched.
 */
export function proxy(request: NextRequest) {
  return publicHostAllows(request) ? onward(request) : new NextResponse("Not found", { status: 404 });
}

/** On to the app, with the path asked for in NEXT_PATH_HEADER. */
function onward(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(NEXT_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

/** False only for a request on PUBLIC_BASE_URL's host that isn't a signed PDF, the health check or a webhook. */
function publicHostAllows(request: NextRequest) {
  const publicBase = process.env.PUBLIC_BASE_URL;
  if (!publicBase) return true;
  let publicHost: string;
  let appHost: string;
  try {
    publicHost = new URL(publicBase).host;
    appHost = new URL(process.env.APP_URL ?? "http://localhost:3000").host;
  } catch {
    return true;
  }
  if (publicHost === appHost) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  if (host !== publicHost) return true;
  const { pathname } = request.nextUrl;
  if (request.method === "GET" && pathname.startsWith("/api/files/") && pathname.endsWith(".pdf")) return true;
  if (request.method === "GET" && pathname === "/api/health") return true;
  if (request.method === "POST" && (pathname === "/api/webhooks/payment" || /^\/api\/webhooks\/print\/[a-z0-9-]+$/.test(pathname))) return true;
  return false;
}
