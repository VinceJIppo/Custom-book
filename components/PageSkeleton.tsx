/**
 * What a page shows while the server is still making it (the loading.tsx of the busiest pages; never
 * one around every page, whose own redirects would then stop being real ones): quiet blocks in the shape of the page that is coming, in the paper-sunk well color
 * of both themes, so a slow moment looks like a page arriving instead of a frozen site. The blocks sit
 * where the real back link, heading and cards will be, so the page doesn't jump when it arrives. They
 * pulse gently, and stay still for anyone who asks for less motion. No buttons: nothing can be done yet.
 */
type Shape = "page" | "book" | "person" | "form";

const BAR = "rounded-full bg-paper-sunk";
const BLOCK = "rounded-[var(--radius-sm)] bg-paper-sunk";

/** The back link (on pages that have one) and the heading above every page (min-h-11 and .heading's 36px line). */
function Top({ lines = 1, back = true }: { lines?: number; back?: boolean }) {
  return (
    <div>
      {back && (
        <div className="flex min-h-11 items-center">
          <div className={`h-4 w-44 max-w-full ${BAR}`} />
        </div>
      )}
      <div className={`${back ? "mt-1 " : ""}h-9 w-3/4 max-w-md ${BLOCK}`} />
      <div className="mt-3 space-y-2">
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className={`h-4 ${i === lines - 1 ? "w-2/3" : "w-full"} max-w-2xl ${BAR}`} />
        ))}
      </div>
    </div>
  );
}

function CardLines({ lines }: { lines: number }) {
  return (
    <div className="ss-card space-y-3">
      <div className={`h-6 w-1/2 max-w-xs ${BLOCK}`} />
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className={`h-4 ${i === lines - 1 ? "w-3/5" : "w-full"} ${BAR}`} />
      ))}
    </div>
  );
}

/** `back`: false for a page with no back link above its heading (the family form). */
export function PageSkeleton({ shape = "page", back = true }: { shape?: Shape; back?: boolean }) {
  return (
    <div className="space-y-6" role="status" aria-busy="true" data-testid={`loading-${shape}`}>
      <span className="sr-only">Loading</span>
      <div className="space-y-6 motion-safe:animate-pulse" aria-hidden="true">
        {shape === "book" ? (
          <>
            <Top />
            {/* The flipbook: one page on a phone, a spread from tablet width up. */}
            <div className={`mx-auto aspect-square w-full max-w-md sm:aspect-[2/1] sm:max-w-none ${BLOCK}`} />
          </>
        ) : shape === "person" ? (
          <>
            <Top />
            <div className="ss-card space-y-4">
              <div className={`aspect-[3/2] w-full max-w-sm ${BLOCK}`} />
              <div className={`h-4 w-full ${BAR}`} />
              <div className={`h-4 w-2/3 ${BAR}`} />
            </div>
            <CardLines lines={2} />
          </>
        ) : shape === "form" ? (
          <>
            <Top lines={2} back={back} />
            <div className="ss-card space-y-5">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="space-y-2">
                  <div className={`h-4 w-32 ${BAR}`} />
                  {/* An input's height (52px, like the buttons). */}
                  <div className={`h-[52px] w-full ${BLOCK}`} />
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <Top lines={2} />
            <CardLines lines={3} />
            <CardLines lines={2} />
          </>
        )}
      </div>
    </div>
  );
}
