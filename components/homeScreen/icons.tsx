/**
 * Small line icons for the home screen steps: our own simple drawings of the buttons a parent looks
 * for (never Apple's or Google's artwork), in the brand's icon style (rounded 1.75px lines in
 * currentColor, BRAND.md section 9) and colored delft, so they read in both themes.
 */
const BOX = "inline-block h-[1.4em] shrink-0 align-[-0.35em] text-delft";

/** `box` trims the drawing's empty sides (a narrow icon sits close to its comma); `width` matches it. */
function Icon({ label, box = "0 0 24 24", width = "w-[1.4em]", children }: { label?: string; box?: string; width?: string; children: React.ReactNode }) {
  return (
    <svg
      viewBox={box}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`${BOX} ${width}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      data-testid="home-screen-icon"
    >
      {children}
    </svg>
  );
}

/** Safari's ••• button: three dots in a circle. It stands in for the word, so it carries a name. */
export function MoreIcon() {
  return (
    <Icon label="the ••• button">
      <circle cx="12" cy="12" r="9.25" />
      <path d="M7.75 12h.01M12 12h.01M16.25 12h.01" strokeWidth="2.6" />
    </Icon>
  );
}

/** The Share button: a square open at the top with an arrow out of it. The words beside it name it. */
export function ShareIcon() {
  return (
    <Icon box="3 0 18 24" width="w-[1.05em]">
      <path d="M8.5 9.5H7.25a1.75 1.75 0 0 0-1.75 1.75v8a1.75 1.75 0 0 0 1.75 1.75h9.5a1.75 1.75 0 0 0 1.75-1.75v-8a1.75 1.75 0 0 0-1.75-1.75H15.5" />
      <path d="M12 14.5V3" />
      <path d="M8.75 6.25 12 3l3.25 3.25" />
    </Icon>
  );
}

/** Chrome's menu on Android: three dots, one above the other. The words beside it name it. */
export function MenuDotsIcon() {
  return (
    <Icon box="7 0 10 24" width="w-[0.6em]">
      <path d="M12 5.5h.01M12 12h.01M12 18.5h.01" strokeWidth="2.8" />
    </Icon>
  );
}
