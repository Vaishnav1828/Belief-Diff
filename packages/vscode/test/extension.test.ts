import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, type Provider, type StructuredRequest } from "@belief-diff/core";
import { main } from "../../cli/src/main.js";
import { recorded } from "./vscode-stub.js";
import { activate } from "../src/extension.js";

// The extension drives the real bd CLI, so it needs the built one (npm run build).
const BD = fileURLToPath(new URL("../../cli/dist/bd.js", import.meta.url));

const provider: Provider = {
  name: "gemini",
  modelFor: () => "fake",
  async generate<T>(req: StructuredRequest<T>): Promise<T> {
    if (req.system.startsWith("You write probe tests")) {
      return {
        code: `import test from "node:test";
import assert from "node:assert/strict";
import { listOrders } from "../../src/orders.js";
test("own orders only", () => { listOrders("asha"); assert.deepEqual(listOrders("ben").map((o) => o.user), ["ben"], "ben got asha's orders"); });
`,
        checks: "Ben only sees Ben's orders.",
      } as T;
    }
    return {
      held_before: true,
      verdict: "broken",
      confidence: "high",
      evidence: [{ file: "src/orders.js", side: "after", line: 3, snippet: "cache ??= orders.filter(...)" }],
      reason: "The cache ignores the user.",
      counterexample: "asha lists, then ben gets asha's list.",
    } as T;
  },
};

let repo: string;
const flush = async () => {
  for (let i = 0; i < 100 && recorded.tree.provider.refreshing; i++) await new Promise((r) => setTimeout(r, 50));
};

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "bd-vscode-"));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", type: "module" }));
  writeFileSync(join(repo, "src/orders.js"), `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];\nexport const listOrders = (user) => orders.filter((o) => o.user === user);\n`);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await main(["init", "--no-hooks"], repo);
  await main(["pin", "Students can only see their own orders"], repo);
  write.mockRestore();
  writeFileSync(
    join(repo, "src/orders.js"),
    `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];\nlet cache;\nexport const listOrders = (user) => (cache ??= orders.filter((o) => o.user === user));\n`,
  );
  const store = BeliefStore.open(repo);
  await runCheck(repo, store, { provider });
  store.close();

  recorded.folders = [{ uri: { fsPath: repo } }];
  recorded.config = { bdPath: BD };
  activate({ subscriptions: [] } as any);
  await new Promise((r) => setTimeout(r, 10));
  await flush();
}, 60_000);

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe.skipIf(!existsSync(BD))("the extension on a repo with a broken belief", () => {
  it("shows the belief under 'Broke or weakened' as PROVEN BROKEN", () => {
    const p = recorded.tree.provider;
    const top = p.getChildren();
    expect(top[0].label).toBe("Broke or weakened");
    const [belief] = p.getChildren(top[0]);
    const item = p.getTreeItem(belief);
    expect(item.label).toBe("#1 Students can only see their own orders");
    expect(item.description).toBe("PROVEN BROKEN");
    expect(item.contextValue).toBe("belief.attention.probe");
    const details = p.getChildren(belief).map((d: any) => d.label);
    expect(details).toContain("The cache ignores the user.");
    expect(details.some((d: string) => d.startsWith("src/orders.js:3"))).toBe(true);
    expect(recorded.tree.message).toBe("1 of your 1 beliefs broke.");
    expect(recorded.status.text).toContain("1 belief broke");
  });

  it("puts an error in the Problems panel on the line that broke it", () => {
    const list = recorded.diagnostics.get(join(repo, "src/orders.js").replace(/\\/g, "/"));
    expect([...recorded.diagnostics.keys()]).toEqual([join(repo, "src/orders.js").replace(/\\/g, "/")]);
    expect(list).toHaveLength(1);
    expect(list![0].severity).toBe(0);
    expect(list![0].range.startLine).toBe(2);
    expect(list![0].message).toContain("PROVEN BROKEN #1");
  });

  it("Fix writes the repair prompt through bd and opens it", async () => {
    await recorded.commands.get("beliefDiff.fix")!();
    expect(existsSync(join(repo, ".belief-diff/fix-1.md"))).toBe(true);
    expect(recorded.opened.at(-1)).toContain("fix-1.md");
  }, 30_000);

  it("Fix with Claude Code types the bd command into a terminal", async () => {
    await recorded.commands.get("beliefDiff.fixRun")!();
    expect(recorded.terminalLines.at(-1)).toMatch(/bd\.js"? fix 1 --run$/);
  });

  it("Re-run probe reports still broken, then Pin as test saves the probe once it passes", async () => {
    await recorded.commands.get("beliefDiff.probe")!();
    expect(recorded.warnings.at(-1)).toContain("FAIL  #1 is still broken");
    writeFileSync(join(repo, "src/orders.js"), `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];\nexport const listOrders = (user) => orders.filter((o) => o.user === user);\n`);
    recorded.answers.push("Pin as test");
    await recorded.commands.get("beliefDiff.probe")!();
    expect(recorded.info.some((m) => m.includes("PASS  #1 holds again"))).toBe(true);
    expect(recorded.opened.at(-1)).toMatch(/tests[\\/]beliefs[\\/]belief-1-.*\.test\.mjs$/);
    await flush();
    const top = recorded.tree.provider.getChildren();
    expect(top[0].label).toBe("Fixed since the checkpoint");
    expect(recorded.diagnostics.size).toBe(0);
  }, 60_000);

  it("Accept asks first and does nothing when you say no", async () => {
    recorded.answers.push(undefined);
    await recorded.commands.get("beliefDiff.accept")!();
    const store = BeliefStore.open(repo);
    expect(store.belief(1)).toBeTruthy();
    store.close();
  });
});
