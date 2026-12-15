import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BeliefStore,
  probeTarget,
  proveBelief,
  rerunProbe,
  runCheck,
  snapshot,
  type Provider,
  type StructuredRequest,
  type Verdict,
} from "../src/index.js";

const MONOREPO_MODULES = fileURLToPath(new URL("../../../node_modules", import.meta.url));

/** Orders module where the belief holds: each user only gets their own orders. */
const ORDERS_BEFORE = `const orders = [
  { id: 1, user: "asha", item: "dosa" },
  { id: 2, user: "ben", item: "idli" },
];
export function listOrders(user) {
  return orders.filter((o) => o.user === user);
}
`;

/** The agent's "make it faster" change: a cache keyed by nothing, so the first user's list is served to all. */
const ORDERS_AFTER = `const orders = [
  { id: 1, user: "asha", item: "dosa" },
  { id: 2, user: "ben", item: "idli" },
];
let cache;
export function listOrders(user) {
  cache ??= orders.filter((o) => o.user === user);
  return cache;
}
`;

const GOOD_PROBE = `import test from "node:test";
import assert from "node:assert/strict";
import { listOrders } from "../../src/orders.js";

test("each user only sees their own orders", () => {
  assert.deepEqual(listOrders("asha").map((o) => o.id), [1]);
  const ben = listOrders("ben");
  assert.ok(ben.every((o) => o.user === "ben"), "ben got asha's order " + ben.map((o) => o.id).join(","));
});
`;

/** Wrong on the checkpoint: asserts something the belief never said. */
const BAD_PROBE = `import test from "node:test";
import assert from "node:assert/strict";
import { listOrders } from "../../src/orders.js";

test("wrong", () => {
  assert.equal(listOrders("asha").length, 2);
});
`;

const BROKEN: Verdict = {
  held_before: true,
  verdict: "broken",
  confidence: "high",
  evidence: [{ file: "src/orders.js", side: "after", line: 7, snippet: "cache ??= orders.filter(...)" }],
  reason: "The cache ignores the user.",
  counterexample: "asha lists her orders, then ben gets asha's list.",
};

/** A provider that answers judge calls with a verdict and probe calls with the next queued probe. */
function scripted(verdict: Verdict, probes: string[]): Provider & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    name: "gemini",
    prompts,
    modelFor: () => "fake",
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      prompts.push(req.user);
      if (req.system.startsWith("You write probe tests")) {
        const code = probes.shift() ?? GOOD_PROBE;
        return { code: "```js\n" + code + "```", checks: "Each user only sees their own orders." } as T;
      }
      return verdict as T;
    },
  };
}

let repo: string;
const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "bd-probe-"));
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "canteen", type: "module" }));
  writeFileSync(join(repo, "src/orders.js"), ORDERS_BEFORE);
  writeFileSync(join(repo, "tests/smoke.test.mjs"), "import test from 'node:test';\ntest('ok', () => {});\n");
  sh("init", "-q");
  writeFileSync(join(repo, ".git/info/exclude"), ".belief-diff/\n");
  sh("add", "-A");
  sh("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

async function shas() {
  const baseline = await snapshot(repo, "baseline");
  writeFileSync(join(repo, "src/orders.js"), ORDERS_AFTER);
  const current = await snapshot(repo, "current");
  return { baseline, current };
}

const belief = { id: 1, text: "Students can only see their own orders", kind: "access" as const };

describe("probe tests", () => {
  it("names the probe after the belief, in the repo's test folder", async () => {
    const sha = await snapshot(repo, "baseline");
    expect(await probeTarget(repo, sha, belief)).toEqual({
      runner: "node",
      path: "tests/beliefs/belief-1-students-can-only-see-their-own-orders.test.mjs",
    });
  });

  it("proves a belief broken: passes on the checkpoint, fails on the new code", async () => {
    const { baseline, current } = await shas();
    const provider = scripted(BROKEN, [GOOD_PROBE]);
    const result = await proveBelief(repo, { belief, verdict: BROKEN, baseline, current, changes: [] }, { provider });
    expect(result.outcome).toBe("proven");
    expect(result.before?.passed).toBe(true);
    expect(result.after?.passed).toBe(false);
    expect(result.after?.output).toMatch(/ben got asha's order 1/);
    expect(result.code.startsWith("```")).toBe(false);
    expect(result.attempts).toBe(1);
  });

  it("throws away a probe that fails on the checkpoint, after one repair attempt", async () => {
    const { baseline, current } = await shas();
    const provider = scripted(BROKEN, [BAD_PROBE, BAD_PROBE]);
    const result = await proveBelief(repo, { belief, verdict: BROKEN, baseline, current, changes: [] }, { provider });
    expect(result.outcome).toBe("invalid");
    expect(result.after).toBeUndefined();
    expect(result.attempts).toBe(2);
    // The second attempt is told why the first was rejected.
    expect(provider.prompts[1]).toMatch(/FAILED on the checkpoint/);
  });

  it("repairs a probe that failed on the checkpoint, then proves the break", async () => {
    const { baseline, current } = await shas();
    const provider = scripted(BROKEN, [BAD_PROBE, GOOD_PROBE]);
    const result = await proveBelief(repo, { belief, verdict: BROKEN, baseline, current, changes: [] }, { provider });
    expect(result.outcome).toBe("proven");
    expect(result.attempts).toBe(2);
  });

  it("says not reproduced when the probe passes on the new code too", async () => {
    const baseline = await snapshot(repo, "baseline");
    writeFileSync(join(repo, "src/orders.js"), ORDERS_BEFORE + "\n// harmless comment\n");
    const current = await snapshot(repo, "current");
    const result = await proveBelief(repo, { belief, verdict: BROKEN, baseline, current, changes: [] }, { provider: scripted(BROKEN, []) });
    expect(result.outcome).toBe("not_reproduced");
  });

  it("leaves no worktrees or probe files behind", async () => {
    const { baseline, current } = await shas();
    await proveBelief(repo, { belief, verdict: BROKEN, baseline, current, changes: [] }, { provider: scripted(BROKEN, []) });
    expect(sh("worktree", "list").trim().split("\n")).toHaveLength(1);
    expect(existsSync(join(repo, "tests/beliefs"))).toBe(false);
    expect(sh("status", "--porcelain")).toBe(" M src/orders.js\n");
  });

  it("re-runs a stored probe on fixed code with no model calls", async () => {
    const { current } = await shas();
    const probe = { path: "tests/beliefs/belief-1-x.test.mjs", code: GOOD_PROBE };
    expect((await rerunProbe(repo, current, probe)).passed).toBe(false);
    writeFileSync(join(repo, "src/orders.js"), ORDERS_BEFORE);
    const fixed = await snapshot(repo, "current");
    expect((await rerunProbe(repo, fixed, probe)).passed).toBe(true);
  });

  it("runs Vitest probes with the repo's node_modules linked into the worktree", async () => {
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: "canteen", type: "module", devDependencies: { vitest: "*" } }),
    );
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    symlinkSync(MONOREPO_MODULES, join(repo, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    sh("add", "-A");
    sh("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "vitest");
    const { baseline, current } = await shas();
    const vitestProbe = `import { expect, it } from "vitest";
import { listOrders } from "../../src/orders.js";
it("each user only sees their own orders", () => {
  listOrders("asha");
  expect(listOrders("ben").map((o) => o.user), "ben got someone else's order").toEqual(["ben"]);
});
`;
    const result = await proveBelief(
      repo,
      { belief, verdict: BROKEN, baseline, current, changes: [] },
      { provider: scripted(BROKEN, [vitestProbe]) },
    );
    expect(result.path).toMatch(/\.test\.js$/);
    expect(result.before?.output).toMatch(/1 passed/);
    expect(result.outcome).toBe("proven");
    // The real node_modules is still there after the worktree is removed.
    expect(readdirSync(MONOREPO_MODULES).length).toBeGreaterThan(10);
  }, 60_000);
});

describe("probes in the check ladder", () => {
  it("marks an access belief PROVEN when its probe fails after and passed before", async () => {
    const store = BeliefStore.open(repo);
    try {
      store.addBelief({
        text: belief.text,
        kind: "access",
        anchors: [{ file: "src/orders.js" }],
        sourceType: "pin",
        sourceRef: "test",
        criticality: "high",
      });
      store.setBaseline(await snapshot(repo, "baseline"));
      writeFileSync(join(repo, "src/orders.js"), ORDERS_AFTER);
      const provider = scripted(BROKEN, [GOOD_PROBE]);
      const first = await runCheck(repo, store, { provider });
      expect(first.results[0]!.source).toBe("probe");
      expect(first.results[0]!.verdict!.verdict).toBe("broken");
      expect(first.results[0]!.probe!.outcome).toBe("proven");
      // A second check of the same code reuses the verdict and the probe.
      const calls = provider.prompts.length;
      const again = await runCheck(repo, store, { provider });
      expect(provider.prompts.length).toBe(calls);
      expect(again.results[0]!.cached).toBe(true);
      expect(again.results[0]!.source).toBe("probe");
      expect(again.results[0]!.probe!.outcome).toBe("proven");
    } finally {
      store.close();
    }
  });

  it("skips probes when they are turned off", async () => {
    const store = BeliefStore.open(repo);
    try {
      store.addBelief({ text: belief.text, kind: "access", anchors: [], sourceType: "pin", sourceRef: "t", criticality: "high" });
      store.setBaseline(await snapshot(repo, "baseline"));
      writeFileSync(join(repo, "src/orders.js"), ORDERS_AFTER);
      const provider = scripted(BROKEN, []);
      const result = await runCheck(repo, store, { provider, probes: false });
      expect(result.results[0]!.source).toBe("judge");
      expect(result.results[0]!.probe).toBeUndefined();
      expect(provider.prompts).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});

describe("loading a local model", () => {
  it("tries once up front, and every belief reports why when the model can't be reached", async () => {
    const store = BeliefStore.open(repo);
    try {
      for (const text of ["Students can only see their own orders", "Ben's orders stay Ben's"]) {
        store.addBelief({ text, kind: "access", anchors: [], sourceType: "pin", sourceRef: "t", criticality: "high" });
      }
      store.setBaseline(await snapshot(repo, "baseline"));
      writeFileSync(join(repo, "src/orders.js"), ORDERS_AFTER);
      let warmUps = 0;
      let calls = 0;
      const provider: Provider = {
        name: "ollama",
        smallModel: true,
        modelFor: () => "m",
        async warmUp() {
          warmUps++;
          throw new Error("Can't reach Ollama at http://127.0.0.1:11434 (connect ECONNREFUSED 127.0.0.1:11434).");
        },
        async generate<T>(): Promise<T> {
          calls++;
          throw new Error("should not be called");
        },
      };
      const progress: string[] = [];
      const result = await runCheck(repo, store, { provider, onProgress: (m) => progress.push(m) });
      expect(warmUps).toBe(1);
      expect(calls).toBe(0);
      expect(progress[0]).toContain("loading m");
      expect(result.results.map((r) => r.error)).toEqual([expect.stringContaining("ECONNREFUSED"), expect.stringContaining("ECONNREFUSED")]);
    } finally {
      store.close();
    }
  });
});

describe("plain-text probe replies from small models", () => {
  it("takes the longest fenced block and the CHECKS line", async () => {
    const { parseProbeReply } = await import("../src/probe.js");
    const out = parseProbeReply("Sure.\n```bash\nnpx vitest\n```\n```js\nimport { it } from 'vitest';\nit('works', () => {});\n```\nCHECKS: it works\n");
    expect(out.code).toBe("import { it } from 'vitest';\nit('works', () => {});\n");
    expect(out.checks).toBe("it works");
  });

  it("falls back to the test's title, and refuses a reply with no test", async () => {
    const { parseProbeReply } = await import("../src/probe.js");
    expect(parseProbeReply("```\ntest(\"ben only sees his own\", () => {});\n```").checks).toBe("ben only sees his own");
    expect(() => parseProbeReply("I can't write that.")).toThrow(/no test/);
  });
});
