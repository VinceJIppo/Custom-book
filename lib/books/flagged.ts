/**
 * What the page editor tells a parent about a flagged picture, from the page's qaIssues. Four
 * groups: the family on a crowded page ("People: " someone missing or drawn like someone else), the
 * words ("Story: "), the pages around it ("Plan: " from the picture's own check against the page's
 * plan, "Continuity: " from the look at the whole book) and the hero's likeness (the rest).
 */
export interface FlaggedNote {
  headline: string;
  people: string[];
  story: string[];
  fit: string[];
  likeness: string[];
}

const FIT = /^(Plan|Continuity): /;

/**
 * A fit note as the parent reads it after "It should show:", what is right first and what the picture
 * shows in brackets, the way a plan note already reads ("Teddy: left of the rock (the picture shows: right
 * of it)"). A whole-book note is stored as "Dad: rides a bike; should be: walks, no bike", which read
 * after "It should show:" would ask for the bike.
 */
function fitLine(issue: string): string {
  const text = issue.replace(FIT, "");
  if (!issue.startsWith("Continuity: ")) return text;
  const m = /^([^:]+): ([\s\S]+); should be: ([\s\S]+)$/.exec(text);
  return m ? `${m[1]}: ${m[3]} (the picture shows: ${m[2]})` : text;
}

export function flaggedNote(issues: string[]): FlaggedNote {
  const people = issues.filter((i) => i.startsWith("People: ")).map((i) => i.slice(8));
  const story = issues.filter((i) => i.startsWith("Story: ")).map((i) => i.slice(7));
  const fit = issues.filter((i) => FIT.test(i)).map(fitLine);
  const likeness = issues.filter((i) => !i.startsWith("Story: ") && !i.startsWith("People: ") && !FIT.test(i)).map((i) => i.replace(/^Likeness: /, ""));
  // What may be wrong, in one sentence: the family, the words and the pages around it, then the hero's likeness.
  const misses = [people.length ? "show everyone like their own drawing" : "", story.length ? "match the words" : "", fit.length ? "fit the pages around it" : ""].filter(Boolean).join(" or ");
  const headline = !misses
    ? "The hero may not look quite like the character sheet here."
    : likeness.length
      ? `This picture may not ${misses}, and the hero may not look quite like the character sheet.`
      : story.length && !fit.length && !people.length
        ? "This picture may not match the words on the page."
        : `This picture may not ${misses}.`;
  return { headline, people, story, fit, likeness };
}
