/** The words for the "drawing now" card (components/DrawingStatus.tsx), kept server-safe. */

/** A character being drawn. */
export function characterDrawing(name: string, options: number) {
  return {
    title: `Drawing ${name} now`,
    detail: `${options > 1 ? `You\u2019ll get ${options} versions to choose from. ` : ""}It usually takes about a minute and appears right here by itself, so there\u2019s nothing to click while you wait.`,
  };
}

/** Several family members drawn together (the "Your new characters" page). */
export function familyDrawing(count: number) {
  return {
    title: count === 1 ? "Drawing 1 character" : `Drawing ${count} characters`,
    detail: "Each one appears here by itself as it finishes, one at a time, so there\u2019s nothing to click while you wait.",
  };
}

/** One page's picture being changed or redrawn. */
export const pageDrawing = {
  title: "Drawing a new picture for this page",
  detail: "It usually takes about a minute. The picture on this page updates by itself when it\u2019s ready, so there\u2019s nothing to click while you wait.",
};
