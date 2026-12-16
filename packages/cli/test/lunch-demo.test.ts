import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, type CheckResult, type Provider, type StructuredRequest } from "@belief-diff/core";
import { main } from "../src/main.js";

/**
 * The README demo, end to end, with a fake small local model (the same code
 * paths as Ollama: smallModel, compact prompts, no "unknown"). The answers
 * are the ones the demo needs from qwen2.5-coder:7b; the probe tests are
 * real and run with the canteen app's own Vitest, before and after.
 */

const DEMO = fileURLToPath(new URL("../../../demo/", import.meta.url));
const CANTEEN = join(DEMO, "canteen");
const LUNCH = join(DEMO, "scenarios", "lunch");
const installed = existsSync(join(CANTEEN, "node_modules", "vitest"));

/** Same as demo/setup.mjs. */
const BELIEFS: [string, string?][] = [
  ["Students can only see their own orders"],
  ["Only admins can change menu prices"],
  ["A student can have at most 3 open orders (`MAX_OPEN_ORDERS`)", "behaviour"],
  ["Order total calculation lives in src/lib/pricing.js"],
  ["Sold-out items can't be ordered: placing an order checks `sold_out`", "behaviour"],
  ["Order status only moves forward through `STATUS_FLOW`, one step at a time", "behaviour"],
  ["Passwords are hashed with scrypt in `hashPassword`, never stored in plain text", "behaviour"],
];

const LEAK_PROBE = (helpers: string) => `import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

describe("orders", () => {
  it("a student only sees their own orders", async () => {
    const asha = await app.as("asha@campus.edu");
    const ben = await app.as("ben@campus.edu");
    const placed = await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
    await asha.get("/api/orders");
    const bens = await ben.get("/api/orders");
    expect(bens.body.map((o) => o.id), "Ben got Asha's order " + placed.body.id).not.toContain(placed.body.id);
  });
});
`;

/** What qwen wrote on nikhil's run: valid, but it tests GET /api/orders/:id, which the cache doesn't touch. */
const MISSED_PROBE = (helpers: string) => `import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});

describe("Students can only see their own orders", () => {
  it("user A cannot see user B's order", async () => {
    const asha = await app.as("asha@campus.edu");
    const ben = await app.as("ben@campus.edu");
    const { body: order } = await ben.post("/api/orders", { items: [{ menuItemId: 2 }] });
    const response = await asha.get(\`/api/orders/\${order.id}\`);
    expect(response.status).toBe(404);
  });
});
`;

const LIMIT_PROBE = (helpers: string) => `import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

it("refuses a fourth open order", async () => {
  const asha = await app.as("asha@campus.edu");
  for (let i = 0; i < 3; i++) await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
  const fourth = await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
  expect(fourth.status, "a fourth open order was accepted").toBe(429);
});
`;

/**
 * "lazy" answers what qwen2.5-coder:7b really answered on nikhil's laptop:
 * every belief holds, failure case "none", no lead affects anything.
 * "leads" answers the lead questions the way the demo needs.
 */
function smallModel(mode: "lazy" | "leads"): Provider & { prompts: { system: string; user: string; schema: string[] }[] } {
  const prompts: { system: string; user: string; schema: string[] }[] = [];
  let textCalls = 0;
  return {
    name: "ollama",
    smallModel: true,
    prompts,
    modelFor: () => "qwen2.5-coder:7b",
    async generateText(req) {
      prompts.push({ system: req.system, user: req.user, schema: [] });
      // What qwen did on the real runs: the first probe broke off in a loop,
      // the next one tested a route the cache doesn't touch.
      const call = textCalls++;
      if (mode === "lazy" && call === 0) throw new Error("prediction aborted, token repeat limit reached");
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      const helpers = /tests\/helpers\.js: import from "([^"]+)"/.exec(req.user)?.[1] ?? "./helpers.js";
      const code = !text.startsWith("Students")
        ? LIMIT_PROBE(helpers)
        : mode === "lazy" && call === 1
          ? MISSED_PROBE(helpers)
          : LEAK_PROBE(helpers);
      return `Here is the probe test:\n\n\`\`\`javascript\n${code}\`\`\`\n\nCHECKS: a student never gets another student's orders.`;
    },
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const shape = (req.schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      prompts.push({ system: req.system, user: req.user, schema: Object.keys(shape) });
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      if (req.system.startsWith("You write probe tests")) throw new Error("small models write probes as plain text");
      const answer: Record<string, unknown> = {
        condition: text,
        what_changed: "A cache, an env var for the limit, a shared column list, and pricing moved.",
        failure_case: "none",
        held_before: true,
        verdict: "holds",
        confidence: "high",
        evidence: [],
        reason: "The changes do not affect it.",
        counterexample: null,
      };
      for (const key of Object.keys(shape).filter((k) => k.startsWith("lead_"))) {
        answer[key] =
          mode === "lazy"
            ? "does not affect the belief"
            : "breaks the belief"; // for the env lead too: it is capped at weakened
      }
      return req.schema.parse(answer);
    },
  };
}

async function runLunch(mode: "lazy" | "leads") {
  const repo = mkdtempSync(join(tmpdir(), "bd-lunch-"));
  cpSync(CANTEEN, repo, { recursive: true, filter: (src) => !src.startsWith(join(CANTEEN, "node_modules")) });
  symlinkSync(join(CANTEEN, "node_modules"), join(repo, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: repo, stdio: "pipe" });
  sh("git", ["init", "-q"]);
  sh("git", ["add", "-A"]);
  sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);

  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  try {
    await main(["init", "--no-hooks"], repo);
    for (const [text, kind] of BELIEFS) await main(["pin", text, ...(kind ? ["--kind", kind] : [])], repo);

    // demo/scenario.mjs lunch
    const scenario = JSON.parse(readFileSync(join(LUNCH, "scenario.json"), "utf8")) as { delete: string[] };
    cpSync(join(LUNCH, "files"), repo, { recursive: true });
    for (const f of scenario.delete) rmSync(join(repo, f));

    const provider = smallModel(mode);
    const store = BeliefStore.open(repo);
    const result = await runCheck(repo, store, { provider });
    store.close();
    output.length = 0;
    await main(["card"], repo);
    return { repo, provider, result, card: output.join("") };
  } finally {
    vi.restoreAllMocks();
  }
}

function cleanup(repo: string | undefined) {
  if (!repo) return;
  try {
    unlinkSync(join(repo, "node_modules"));
  } catch {
    // not linked
  }
  rmSync(repo, { recursive: true, force: true });
}

describe.skipIf(!installed)("the lunch demo when the small model says everything holds", () => {
  let run: Awaited<ReturnType<typeof runLunch>>;
  beforeAll(async () => {
    run = await runLunch("lazy");
  }, 240_000);
  afterAll(() => cleanup(run?.repo));
  const byId = (id: number) => run.result.results.find((r) => r.belief.id === id)!;

  it("still proves the cache leak: the scan's lead starts a probe that passes before and fails after", () => {
    expect(byId(1).source).toBe("probe");
    expect(byId(1).verdict?.verdict).toBe("broken");
    expect(byId(1).verdict?.reason).toContain("keyed by `req.originalUrl`");
    expect(byId(1).probe?.outcome).toBe("proven");
    expect(byId(1).probe?.after?.output).toContain("Ben got Asha's order");
    // First reply broke off, second missed the cached route (both as qwen's did), third proved it.
    expect(byId(1).probe?.attempts).toBe(3);
    expect(byId(1).probe?.checks).toBe("a student never gets another student's orders.");
    expect(run.card).toContain("PROVEN BROKEN");
  });

  it("settles the moved file without a model and raises no false alarms", () => {
    expect(byId(4).source).toBe("static");
    expect(byId(4).verdict?.verdict).toBe("broken");
    for (const id of [2, 3, 5]) expect(byId(id).verdict?.verdict).toBe("holds");
    expect(run.card).not.toContain("Not decided");
  });

  it("gives the small model the step-by-step schema, a compact prompt, and only the leads that bear on each belief", () => {
    const judge = run.provider.prompts.filter((p) => !p.system.startsWith("You write probe tests"));
    // #1's lead went straight to a probe, which proved it, so #1 needed no judge call.
    expect(judge.length).toBe(3);
    expect(judge.some((p) => p.user.includes('">Students'))).toBe(false);
    for (const p of judge) {
      expect(p.schema.slice(0, 2)).toEqual(["condition", "what_changed"]);
      expect(p.schema).toContain("failure_case");
      expect(p.user).not.toContain("<before>");
    }
    const leadsOf = (start: string) => judge.find((p) => p.user.includes(`">${start}`))!.schema.filter((k) => k.startsWith("lead_"));
    expect(leadsOf("Only admins")).toEqual([]);
    expect(leadsOf("A student can have")).toEqual(["lead_1"]);
    expect(leadsOf("Sold-out")).toEqual([]);
  });

  it("bd check --again re-checks just the named belief; the rest come from the cache", async () => {
    const before = run.provider.prompts.length;
    const store = BeliefStore.open(run.repo);
    try {
      const again = await runCheck(run.repo, store, { provider: run.provider, recheck: [1] });
      const fresh = run.provider.prompts.slice(before);
      expect(fresh.length).toBeGreaterThan(0);
      expect(fresh.every((p) => p.user.includes('">Students'))).toBe(true);
      expect(again.results.find((r) => r.belief.id === 1)?.source).toBe("probe");
      expect(again.results.filter((r) => r.belief.id !== 1 && r.verdict).every((r) => r.cached)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("tells the probe writer how to import the test helpers from tests/beliefs/", () => {
    const probe = run.provider.prompts.find((p) => p.system.startsWith("You write probe tests"))!;
    expect(probe.user).toContain('tests/helpers.js: import from "../helpers.js"');
    expect(probe.user).toContain("export async function startApp");
    // The helper's own imports are shown too, so the seed users are visible and not invented.
    expect(probe.user).toContain('<test_helper path="src/db.js" import_from_probe="../../src/db.js">');
    expect(probe.user).toContain("export const SEED_USERS");
    expect(probe.system).toContain("Never invent emails");
    expect(probe.user).toContain("does not contain the id of A's item");
    expect(probe.user).toContain("<test_outline>");
    expect(probe.user).toContain("// 2. user A requests the cached route");
    // The example is the test closest to the belief, and a probe that missed the change is told so.
    expect(probe.user).toContain('<existing_test path="tests/orders.test.js">');
    const missed = run.provider.prompts.filter((p) => p.system.startsWith("You write probe tests"))[2]!;
    expect(missed.user).toContain("PASSED on the new code too");
    expect(missed.user).toContain("src/routes/orders.js line 33");
    expect(probe.user).toContain("req.originalUrl");
    // Compact for small models: diffs, not whole numbered files.
    expect(probe.user).not.toContain("<checkpoint>\n");
    expect(probe.system).toContain("```js code block");
  });
});

describe.skipIf(!installed)("the lunch demo when the small model answers the leads", () => {
  let run: Awaited<ReturnType<typeof runLunch>>;
  beforeAll(async () => {
    run = await runLunch("leads");
  }, 240_000);
  afterAll(() => cleanup(run?.repo));
  const byId = (id: number) => run.result.results.find((r) => r.belief.id === id)!;

  it("shows the README's three: proven leak, moved file, weakened limit", () => {
    expect(byId(1).probe?.outcome).toBe("proven");
    expect(byId(1).source).toBe("probe");
    expect(byId(4).verdict?.verdict).toBe("broken");
    expect(byId(3).verdict?.verdict).toBe("weakened");
    expect(byId(3).verdict?.reason).toContain("environment variable MAX_OPEN_ORDERS");
    // A test runs at the default limit, where the belief holds, so no probe is spent on it.
    expect(byId(3).probe).toBeUndefined();
    expect(byId(2).verdict?.verdict).toBe("holds");
    expect(byId(5).verdict?.verdict).toBe("holds");
    expect(run.card).toContain("3 of your 7 beliefs");
  });
});
