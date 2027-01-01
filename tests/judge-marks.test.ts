import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { average, markPicture, markWords, readAnswers, scoreProblem, type PictureAnswer, type WordAnswer } from "@/lib/judgeMarks";

// What the three readers really wrote when the marks were settled (workshop/story-reliability/STATUS.md).
const settled = readAnswers(JSON.parse(fs.readFileSync("tests/fixtures/word-judges.json", "utf8"))).words;
const APPROVED = { P1: 8.67, P3: 9.17, Q2: 8.83, Q4: 9.33 };
const WEAKER = { P2: 8.33, P4: 6.33, Q1: 7.83, Q3: 7 };

const reader = (judge: number, o: Partial<WordAnswer> = {}): WordAnswer => ({ story: "s", judge, score: 9, why: "", stops: [], rules: [], ...o });
const stop = (page: number, sentence: string) => ({ page, sentence, why: "odd", size: "small" });
const rule = (page: number, name: string) => ({ page, rule: name, sentence: "He ran." });

describe("the marks for words", () => {
  it("pass the owner's four approved stories and fail the four weaker drafts, as when they were settled", () => {
    for (const [name, score] of Object.entries(APPROVED)) {
      const m = markWords(name, settled);
      expect([m.passed, average(m.scores), m.failed], name).toEqual([true, score, []]);
    }
    for (const [name, score] of Object.entries(WEAKER)) {
      const m = markWords(name, settled);
      expect([m.passed, average(m.scores)], name).toEqual([false, score]);
      expect(m.failed.length, name).toBeGreaterThan(0);
    }
  });

  it("need 8.5 on average and nobody under 7", () => {
    expect(scoreProblem([8.5, 8.5, 8.5])).toBeNull();
    expect(scoreProblem([9, 8.5, 7.5])).toContain("8.33 on average");
    expect(scoreProblem([10, 10, 6.5])).toContain("One reader gave 6.5");
    expect(scoreProblem([10, 10])).toContain("2 of 3 readers");
    // 8.4967 is not rounded up to a pass.
    expect(scoreProblem([8.5, 8.5, 8.49])).not.toBeNull();
  });

  it("fail a sentence that stops two readers, also when one quoted more of it, and not two sentences of one page", () => {
    const long = "The moon was not there, and nobody knew where it had gone.";
    const marks = (a: WordAnswer["stops"], b: WordAnswer["stops"]) => markWords("s", [reader(1, { stops: a }), reader(2, { stops: b }), reader(3)]);
    expect(marks([stop(3, long)], [stop(3, "Nobody knew where it had gone.")]).failed[0]).toContain("More than one reader stopped at the same sentence");
    expect(marks([stop(3, long)], [stop(4, long)]).passed).toBe(false);
    const apart = marks([stop(3, long)], [stop(3, "He ate his soup.")]);
    expect(apart).toMatchObject({ passed: true, failed: [] });
    expect(apart.notes).toHaveLength(2);
    // The same reader twice is still one reader.
    expect(marks([stop(3, long), stop(3, long)], []).passed).toBe(true);
  });

  it("fail a rule two readers mark in their own words, and ask for a second look at a rule one marks", () => {
    const two = markWords("s", [reader(1, { rules: [rule(2, "A reason is put in front of an event to explain it")] }), reader(2, { rules: [rule(9, "A reason is explained by the story")] }), reader(3)]);
    expect(two.failed[0]).toContain("More than one reader marked the same rule");
    const one = markWords("s", [reader(1, { rules: [rule(2, "The ending is vague")] }), reader(2, { rules: [rule(3, "Something unsafe for a child to copy")] }), reader(3)]);
    expect(one).toMatchObject({ passed: false, failed: [], incomplete: false });
    expect(one.lookAgain).toHaveLength(2);
  });

  it("say nothing until every reader has answered once", () => {
    expect(markWords("s", [reader(1), reader(2)])).toMatchObject({ passed: false, incomplete: true, failed: ["Only 2 of 3 readers answered. Ask all 3 again."] });
    // Two runs in one file: the better one can't be picked out.
    expect(markWords("s", [reader(1), reader(2), reader(3), reader(3, { score: 10 })]).incomplete).toBe(true);
  });
});

describe("the marks for pictures", () => {
  const ASK = ["Is the moon missing?", "Are there four cups?"];
  const judge = (n: number, answers: Array<PictureAnswer["answers"][number]["answer"]>): PictureAnswer => ({ picture: "/tmp/p1.jpg", judge: n, other: [], answers: ASK.map((question, i) => ({ question, how: "", answer: answers[i] })).filter((a) => a.answer) });
  const mark = (a: PictureAnswer, b: PictureAnswer, soft?: string[]) => markPicture({ name: "p1", ask: ASK, soft }, [a, b]);

  it("need a yes to every question from both judges: cannot tell is no", () => {
    expect(mark(judge(1, ["yes", "yes"]), judge(2, ["yes", "yes"])).passed).toBe(true);
    expect(mark(judge(1, ["yes", "yes"]), judge(2, ["yes", "cannot tell"])).failed).toEqual(["Are there four cups? judge 2 says cannot tell"]);
    expect(mark(judge(1, ["no", "yes"]), judge(2, ["no", "yes"])).passed).toBe(false);
  });

  it("notice a judge who didn't answer, or left a question out", () => {
    expect(markPicture({ name: "p1", ask: ASK }, [judge(1, ["yes", "yes"])]).incomplete).toBe(true);
    expect(mark(judge(1, ["yes", "yes"]), { ...judge(2, ["yes", "yes"]), answers: judge(2, ["yes", "yes"]).answers.slice(1) })).toMatchObject({ passed: false, incomplete: true });
    expect(markPicture({ name: "p1", ask: [] }, [judge(1, ["yes", "yes"]), judge(2, ["yes", "yes"])]).passed).toBe(false);
  });

  it("ask for a second look only where a question allows it, and only for one judge's no", () => {
    expect(mark(judge(1, ["no", "yes"]), judge(2, ["yes", "yes"]), [ASK[0]])).toMatchObject({ passed: false, failed: [], lookAgain: [expect.stringContaining("judge 1 says no")] });
    expect(mark(judge(1, ["no", "yes"]), judge(2, ["no", "yes"]), [ASK[0]]).failed).toHaveLength(1);
  });
});

describe("the script (scripts/judge-marks.ts)", () => {
  it("prints each story with its reasons, and refuses a file without answers", () => {
    const run = (file: string) => {
      try {
        return { code: 0, out: execFileSync("npx", ["tsx", "scripts/judge-marks.ts", file], { encoding: "utf8", stdio: "pipe" }) };
      } catch (err) {
        const e = err as { status: number; stdout: string; stderr: string };
        return { code: e.status, out: e.stdout + e.stderr };
      }
    };
    const marks = run("tests/fixtures/word-judges.json");
    expect(marks.code).toBe(1);
    expect(marks.out).toContain("PASS P3 9.5, 9, 9 (average 9.17)");
    expect(marks.out).toContain("FAIL Q3 7, 7, 7 (average 7)");
    expect(marks.out).toContain("4 of 8 passed.");
    expect(run("package.json")).toMatchObject({ code: 2, out: expect.stringContaining("holds no answers") });
  });
});
