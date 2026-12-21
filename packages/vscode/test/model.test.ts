import { describe, expect, it } from "vitest";
import { checkStage } from "../src/extension.js";
import { headline, parseCard, pinnedPath, problemsFor, resolveCommand, severityOf, shellArgs, statusText, terminalLine, type Card, type CardItem } from "../src/model.js";

const broken = (over: Partial<CardItem> = {}): CardItem => ({
  id: 1,
  text: "Students can only see their own orders",
  kind: "access",
  criticality: "high",
  label: "PROVEN BROKEN",
  source: "probe",
  verdict: {
    verdict: "broken",
    reason: "The cache ignores the user.",
    evidence: [
      { file: "src/orders.js", side: "after", line: 3, snippet: "cache ??= ..." },
      { file: "src/orders.js", side: "before", line: 2, snippet: "filter" },
      { file: ".\\src\\orders.js", side: "after", line: 3, snippet: "dup" },
    ],
  },
  ...over,
});

const card = (items: CardItem[], total = 4): Card => ({
  root: "/repo",
  baseline: "abc1234def",
  provider: "ollama/qwen",
  changedFiles: ["src/orders.js"],
  totalBeliefs: total,
  items,
  fixed: [],
  holds: 2,
  untouched: 1,
  undecided: [],
});

describe("verdicts in the editor", () => {
  it("proven or static broken is an error; model-only or weakened is a warning", () => {
    expect(severityOf(broken())).toBe("error");
    expect(severityOf(broken({ label: "BROKEN", source: "static" }))).toBe("error");
    expect(severityOf(broken({ label: "LIKELY BROKEN", source: "judge" }))).toBe("warning");
    expect(severityOf(broken({ label: "LIKELY WEAKENED", verdict: { ...broken().verdict!, verdict: "weakened" } }))).toBe("warning");
  });

  it("puts one problem on each after-side evidence line, 0-based, without duplicates", () => {
    const problems = problemsFor(card([broken()]));
    expect(problems).toEqual([
      {
        file: "src/orders.js",
        line: 2,
        severity: "error",
        message: "PROVEN BROKEN #1: Students can only see their own orders. The cache ignores the user.",
        beliefId: 1,
      },
    ]);
  });

  it("headline and status bar match the terminal card", () => {
    expect(headline(card([broken()]))).toBe("1 of your 4 beliefs broke.");
    expect(statusText(card([broken(), broken({ id: 2 })]))).toBe("Belief Diff: 2 broke or weakened");
    expect(statusText(card([broken()]))).toBe("Belief Diff: 1 belief broke");
    expect(statusText(card([]))).toBe("Belief Diff: all 4 hold");
    expect(statusText(card([], 0))).toBe("Belief Diff: no beliefs");
  });
});

describe("talking to bd", () => {
  it("parses the JSON line even after warnings", () => {
    const c = parseCard(`(node:1) ExperimentalWarning: SQLite\n${JSON.stringify(card([broken()]))}\n`);
    expect(c.items[0]?.label).toBe("PROVEN BROKEN");
    expect(() => parseCard("nothing")).toThrow(/no JSON/);
  });

  it("reads the pinned test path from bd pin's output", () => {
    expect(pinnedPath("Pinned #3 as a test: tests/beliefs/belief-3.test.mjs\n  Commit it")).toBe("tests/beliefs/belief-3.test.mjs");
  });

  it("runs bd from PATH (through the shell on Windows) or a bd.js path with node", () => {
    expect(resolveCommand("", "win32")).toEqual({ cmd: "bd", args: [], shell: true });
    expect(resolveCommand(undefined, "linux")).toEqual({ cmd: "bd", args: [], shell: false });
    expect(resolveCommand('"C:\\code\\genhacks\\packages\\cli\\dist\\bd.js"', "win32")).toEqual({
      cmd: "node",
      args: ["--disable-warning=ExperimentalWarning", "C:\\code\\genhacks\\packages\\cli\\dist\\bd.js"],
      shell: false,
    });
  });

  it("quotes arguments for cmd.exe when bd runs through the Windows shell", () => {
    expect(shellArgs(["pin", 'orders & "refunds" stay private'], true)).toEqual(["pin", '"orders & ""refunds"" stay private"']);
    expect(shellArgs(["pin", "a & b"], false)).toEqual(["pin", "a & b"]);
    expect(() => shellArgs(["pin", "100% of orders"], true)).toThrow(/bdPath/);
  });

  it("writes terminal lines PowerShell 5.1 can run", () => {
    expect(terminalLine("", ["fix", "3", "--run"], "win32")).toBe("bd fix 3 --run");
    expect(terminalLine("C:\\My Code\\bd.js", ["dashboard"], "win32")).toBe('node --disable-warning=ExperimentalWarning "C:\\My Code\\bd.js" dashboard');
    expect(terminalLine("C:\\Tools\\my bd.exe", ["ack"], "win32")).toBe('& "C:\\Tools\\my bd.exe" ack');
  });
});

describe("check progress", () => {
  it("maps bd check's lines onto the sidebar's steps", () => {
    expect(checkStage("Checking 7 beliefs with ollama/qwen2.5:7b...")).toBe(1);
    expect(checkStage("loading qwen2.5:7b...")).toBe(2);
    expect(checkStage("#3 weakened (judge)")).toBe(2);
    expect(checkStage("#1 writing a probe test and running it before and after...")).toBe(3);
  });
});
