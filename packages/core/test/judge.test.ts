import { describe, expect, it } from "vitest";
import { renderJudgePrompt } from "../src/judge.js";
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
