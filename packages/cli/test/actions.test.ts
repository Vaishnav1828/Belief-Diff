import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, snapshot, type Provider, type StructuredRequest } from "@belief-diff/core";
import { fixPrompt, pinProbe, reprobe, resultFor } from "../src/actions.js";
import { main } from "../src/main.js";
import { startDashboard } from "../src/server.js";

const BEFORE = `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];
export const listOrders = (user) => orders.filter((o) => o.user === user);
`;
const AFTER = `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];
let cache;
export const listOrders = (user) => (cache ??= orders.filter((o) => o.user === user));
`;
const PROBE = `import test from "node:test";
import assert from "node:assert/strict";
import { listOrders } from "../../src/orders.js";
test("each user only sees their own orders", () => {
  listOrders("asha");
  assert.deepEqual(listOrders("ben").map((o) => o.user), ["ben"], "ben got asha's orders");
});
`;

const provider: Provider = {
  name: "gemini",
  modelFor: () => "fake",
  async generate<T>(req: StructuredRequest<T>): Promise<T> {
    if (req.system.startsWith("You write probe tests")) return { code: PROBE, checks: "Ben only sees Ben's orders." } as T;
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
let output: string[];
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "bd-actions-"));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", type: "module" }));
  writeFileSync(join(repo, "src/orders.js"), BEFORE);
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  await main(["init", "--no-hooks"], repo);
  await main(["pin", "Students can only see their own orders"], repo);
  writeFileSync(join(repo, "src/orders.js"), AFTER);
  const store = BeliefStore.open(repo);
  await runCheck(repo, store, { provider });
  store.close();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

const printed = () => output.join("");

describe("acting on a broken belief", () => {
  it("bd card shows PROVEN BROKEN with the probe's failure", async () => {
    await main(["card"], repo);
    expect(printed()).toContain("PROVEN BROKEN");
    expect(printed()).toContain("ben got asha's orders");
  });

  it("bd card --json prints the same card the dashboard and the VS Code extension read", async () => {
    expect(await main(["card", "--json"], repo)).toBe(0);
    const card = JSON.parse(printed().trim().split("\n").at(-1)!);
    expect(card.totalBeliefs).toBe(1);
    expect(card.items[0]).toMatchObject({ id: 1, label: "PROVEN BROKEN", source: "probe" });
    expect(card.items[0].verdict.evidence[0]).toMatchObject({ file: "src/orders.js", side: "after", line: 3 });
    expect(card.changedFiles).toEqual(["src/orders.js"]);
  });

  it("the repair prompt carries the belief, the evidence and the probe", () => {
    const store = BeliefStore.open(repo);
    const prompt = fixPrompt(resultFor(store, 1), store.baseline()!);
    store.close();
    expect(prompt).toContain('The developer believes: "Students can only see their own orders"');
    expect(prompt).toContain("src/orders.js:3");
    expect(prompt).toContain('import { listOrders } from "../../src/orders.js"');
    expect(prompt).toContain("bd probe 1");
  });

  it("bd fix writes the prompt to .belief-diff without starting anything", async () => {
    expect(await main(["fix", "1"], repo)).toBe(0);
    expect(readFileSync(join(repo, ".belief-diff/fix-1.md"), "utf8")).toContain("# Fix a broken belief (#1)");
    expect(git("status", "--porcelain")).toBe(" M src/orders.js\n");
  });

  it("bd probe re-runs the stored probe: still broken, then fixed", async () => {
    expect(await main(["probe", "1"], repo)).toBe(1);
    expect(printed()).toContain("FAIL  #1 is still broken");
    writeFileSync(join(repo, "src/orders.js"), BEFORE);
    expect(await main(["probe", "1"], repo)).toBe(0);
    expect(printed()).toContain("PASS  #1 holds again");
    const store = BeliefStore.open(repo);
    expect(store.belief(1)!.status).toBe("holds");
    expect(resultFor(store, 1).source).toBe("probe");
    store.close();
  });

  it("bd pin <id> saves the probe as a real test and marks the belief pinned", async () => {
    writeFileSync(join(repo, "src/orders.js"), BEFORE);
    const store = BeliefStore.open(repo);
    await reprobe(repo, store, 1);
    store.close();
    expect(await main(["pin", "1"], repo)).toBe(0);
    const path = join(repo, "tests/beliefs/belief-1-students-can-only-see-their-own-orders.test.mjs");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toMatch(/^\/\/ Belief Diff pinned this belief as a test/);
    // The pinned test runs green with the repo's own runner.
    execFileSync(process.execPath, ["--test", path], { cwd: repo, stdio: "pipe" });
    const after = BeliefStore.open(repo);
    expect(after.belief(1)!.sourceRef).toContain("pinned as test");
    after.close();
  });
});

describe("dashboard API", () => {
  it("serves the card, refuses writes without the header, and runs actions", async () => {
    const { server, url } = await startDashboard(repo, { port: 0, provider });
    try {
      const state = await (await fetch(`${url}api/state`)).json();
      expect(state.items).toHaveLength(1);
      expect(state.items[0].label).toBe("PROVEN BROKEN");
      expect(state.items[0].probe.after.passed).toBe(false);

      expect((await fetch(`${url}api/beliefs/1/accept`, { method: "POST" })).status).toBe(403);

      writeFileSync(join(repo, "src/orders.js"), BEFORE);
      const probe = await fetch(`${url}api/beliefs/1/probe`, { method: "POST", headers: { "X-Belief-Diff": "1" } });
      const body = await probe.json();
      expect(body.result.passed).toBe(true);
      expect(body.state.items).toHaveLength(0);
      expect(body.state.fixed[0].id).toBe(1);

      const ack = await (await fetch(`${url}api/ack`, { method: "POST", headers: { "X-Belief-Diff": "1" } })).json();
      expect(ack.items).toHaveLength(0);
      expect(ack.fixed).toHaveLength(0);
    } finally {
      server.close();
    }
  });

  it("only answers requests addressed to localhost", async () => {
    const { server, port } = await startDashboard(repo, { port: 0, provider });
    try {
      const res = await new Promise<number>((resolve) => {
        import("node:http").then(({ request }) => {
          request({ host: "127.0.0.1", port, path: "/api/state", headers: { host: "evil.example" } }, (r) => resolve(r.statusCode!)).end();
        });
      });
      expect(res).toBe(403);
    } finally {
      server.close();
    }
  });
});
