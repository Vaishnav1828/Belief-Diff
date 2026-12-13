import { describe, expect, it } from "vitest";
import { brokenCases } from "../cases/broken.js";
import { holdsCases } from "../cases/holds.js";
import { extractionCases } from "../prompts/extraction.js";
import { buildJudgeInput, coversAll } from "../src/load.js";

const all = [...brokenCases, ...holdsCases];

describe("spike fixtures", () => {
  it("has 10 breaking and 10 harmless pairs with unique ids", () => {
    expect(brokenCases).toHaveLength(10);
    expect(holdsCases).toHaveLength(10);
    expect(new Set(all.map((c) => c.id)).size).toBe(20);
    expect(brokenCases.every((c) => c.expected !== "holds")).toBe(true);
    expect(holdsCases.every((c) => c.expected === "holds")).toBe(true);
  });

  it("pairs every pinned belief with one break and one harmless change", () => {
    const broken = brokenCases.map((c) => c.belief.text).sort();
    const holds = holdsCases.map((c) => c.belief.text).sort();
    expect(holds).toEqual(broken);
  });

  it.each(all.map((c) => [c.id, c] as const))("%s applies cleanly to the toy repo", (_id, c) => {
    const input = buildJudgeInput(c);
    expect(input.changes.length).toBeGreaterThan(0);
    for (const ch of input.changes) expect(ch.before).not.toBe(ch.after);
  });

  it("has 10 extraction prompts, two of which hold no belief", () => {
    expect(extractionCases).toHaveLength(10);
    expect(extractionCases.filter((p) => p.max === 0)).toHaveLength(2);
  });

  it("matches keywords loosely", () => {
    expect(coversAll("Rate limiting lives in middleware/rateLimit.ts", ["ratelimit"])).toBe(true);
    expect(coversAll("getUser() throws when missing", ["getuser", "throw"])).toBe(true);
    expect(coversAll("Students see only their own orders", ["own", "orders"])).toBe(true);
    expect(coversAll("Auth is messy", ["admin"])).toBe(false);
  });
});

describe("Windows line endings", () => {
  it("applies every edit when the toy repo was checked out with CRLF", async () => {
    const { mkdtempSync, cpSync, readdirSync, readFileSync, writeFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { TOY_REPO } = await import("../src/load.js");
    const root = mkdtempSync(join(tmpdir(), "toy-crlf-"));
    cpSync(TOY_REPO, root, { recursive: true });
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
    for (const file of walk(root)) writeFileSync(file, readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
    for (const c of all) {
      const input = buildJudgeInput(c, root.endsWith("/") ? root : `${root}/`);
      for (const ch of input.changes) expect(ch.before ?? "").not.toContain("\r");
    }
  });
});
