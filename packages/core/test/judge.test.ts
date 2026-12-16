import { describe, expect, it } from "vitest";
import { fromSmallModel, renderJudgePrompt } from "../src/judge.js";
import { numbered, unifiedDiff } from "../src/diff.js";

describe("judge prompt", () => {
  it("numbers lines so the judge can cite them", () => {
    expect(numbered("a\nb")).toBe("1 | a\n2 | b");
  });

  it("renders before, after, diff and context", () => {
    const prompt = renderJudgePrompt({
      belief: { text: "x is 1", kind: "behaviour" },
      changes: [{ path: "src/x.ts", before: "export const x = 1;\n", after: "export const x = 2;\n" }],
      context: [{ path: "src/y.ts", content: "import { x } from './x';" }],
    });
    expect(prompt).toContain('<belief kind="behaviour">x is 1</belief>');
    expect(prompt).toContain("-export const x = 1;");
    expect(prompt).toContain("+export const x = 2;");
    expect(prompt).toContain('<unchanged_file path="src/y.ts">');
  });

  it("marks added and deleted files", () => {
    const added = unifiedDiff({ path: "n.ts", before: null, after: "new\n" });
    expect(added).toContain("/dev/null");
    const prompt = renderJudgePrompt({
      belief: { text: "t", kind: "location" },
      changes: [{ path: "gone.ts", before: "old\n", after: null }],
    });
    expect(prompt).toContain("(file deleted)");
  });
});

describe("small-model judge", () => {
  const base = {
    condition: "c",
    what_changed: "w",
    held_before: true,
    confidence: "high" as const,
    evidence: [],
    reason: "r",
  };

  it("keeps no counterexample for a belief that holds", () => {
    const v = fromSmallModel({ ...base, failure_case: "none", verdict: "holds", counterexample: "ignored" });
    expect(v.verdict).toBe("holds");
    expect(v.counterexample).toBeNull();
    expect(v.analysis).toContain("Condition: c");
  });

  it("uses the failure case as the counterexample when the model left it out", () => {
    const v = fromSmallModel({ ...base, failure_case: "Set MAX_OPEN_ORDERS=abc", verdict: "weakened", counterexample: null });
    expect(v.counterexample).toBe("Set MAX_OPEN_ORDERS=abc");
  });

  it("does not turn \"none\" into a counterexample", () => {
    const v = fromSmallModel({ ...base, failure_case: "None.", verdict: "broken", counterexample: null });
    expect(v.counterexample).toBeNull();
  });

  it("compact prompts leave out the full before text but keep the diff", () => {
    const input = {
      belief: { text: "x is 1", kind: "behaviour" as const },
      changes: [{ path: "src/x.ts", before: "export const x = 1;\n", after: "export const x = 2;\n" }],
    };
    const full = renderJudgePrompt(input);
    const compact = renderJudgePrompt(input, { compact: true });
    expect(full).toContain("<before>");
    expect(compact).not.toContain("<before>");
    expect(compact).toContain("-export const x = 1;");
    expect(compact).toContain("<after>");
    expect(renderJudgePrompt({ ...input, changes: [{ path: "n.ts", before: null, after: "new\n" }] }, { compact: true })).toContain(
      "(file did not exist)",
    );
  });
});
