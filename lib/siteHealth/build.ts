/**
 * Which build this process runs, and where. The build is the commit Render deployed
 * (RENDER_GIT_COMMIT), the same value next.config.ts uses as deploymentId: every code file of a
 * page carries it as ?dpl=, so a page's build and the server's can be compared (components/brand/codeGuard.ts).
 */
import os from "node:os";

/** The build this server runs, or null on a computer that isn't a Render deploy. */
export function serverBuild(): string | null {
  return process.env.RENDER_GIT_COMMIT || null;
}

/** What a start is recorded under when there is no build id (your own computer). */
export const LOCAL_BUILD = "local";

/** A build as people read it: the short commit (7 characters), or "local". */
export function shortBuild(build: string | null | undefined): string {
  if (!build || build === LOCAL_BUILD) return LOCAL_BUILD;
  return build.slice(0, 7);
}

/** Render's instance id (one per running copy of the service), or the host name. */
export function instanceName(): string | null {
  const name = process.env.RENDER_INSTANCE_ID || os.hostname();
  return name ? name.slice(0, 100) : null;
}
