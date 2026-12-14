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

function smallModel(): Provider & { prompts: { system: string; user: string; schema: string[] }[] } {
  const prompts: { system: string; user: string; schema: string[] }[] = [];
  const small = (verdict: "holds" | "broken" | "weakened", failure: string, reason: string) => ({
    condition: "c",
    what_changed: "w",
    failure_case: failure,
    held_before: true,
    verdict,
    confidence: "high",
    evidence: [],
    reason,
    counterexample: null,
  });
  return {
    name: "ollama",
    smallModel: true,
    prompts,
    modelFor: () => "qwen2.5-coder:7b",
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const shape = (req.schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      prompts.push({ system: req.system, user: req.user, schema: Object.keys(shape) });
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      if (req.system.startsWith("You write probe tests")) {
        const helpers = /tests\/helpers\.js: import from "([^"]+)"/.exec(req.user)?.[1] ?? "./helpers.js";
        const code = text.startsWith("Students") ? LEAK_PROBE(helpers) : LIMIT_PROBE(helpers);
        return { code, checks: "t" } as T;
      }
      const answer = text.startsWith("Students")
        ? small("broken", "Asha GETs /api/orders, then Ben GETs /api/orders and gets Asha's cached list.", "The orders cache is keyed by URL only.")
        : text.startsWith("A student can have")
          ? small("weakened", "Set MAX_OPEN_ORDERS=abc: Number gives NaN and open >= NaN is false.", "The limit now comes from an environment variable.")
          : small("holds", "none", "Still true.");
      return req.schema.parse(answer);
    },
  };
}

describe.skipIf(!installed)("the lunch demo on a small local model", () => {
  let repo: string;
  let result: CheckResult;
  let provider: ReturnType<typeof smallModel>;
  let card = "";

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), "bd-lunch-"));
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
    await main(["init", "--no-hooks"], repo);
    for (const [text, kind] of BELIEFS) await main(["pin", text, ...(kind ? ["--kind", kind] : [])], repo);

    // demo/scenario.mjs lunch
    const scenario = JSON.parse(readFileSync(join(LUNCH, "scenario.json"), "utf8")) as { delete: string[] };
    cpSync(join(LUNCH, "files"), repo, { recursive: true });
    for (const f of scenario.delete) rmSync(join(repo, f));

    provider = smallModel();
    const store = BeliefStore.open(repo);
    result = await runCheck(repo, store, { provider });
    store.close();
    output.length = 0;
    await main(["card"], repo);
    card = output.join("");
    vi.restoreAllMocks();
  }, 240_000);

  afterAll(() => {
    if (!repo) return;
    try {
      unlinkSync(join(repo, "node_modules"));
    } catch {
      // not linked
    }
    rmSync(repo, { recursive: true, force: true });
  });

  const byId = (id: number) => result.results.find((r) => r.belief.id === id)!;

  it("proves the cache leak with a probe that passed before and fails after", () => {
    expect(byId(1).source).toBe("probe");
    expect(byId(1).verdict?.verdict).toBe("broken");
    expect(byId(1).probe?.outcome).toBe("proven");
    expect(byId(1).probe?.after?.output).toContain("Ben got Asha's order");
  });

  it("settles the moved file without a model, and keeps the limit as likely weakened", () => {
    expect(byId(4).source).toBe("static");
    expect(byId(4).verdict?.verdict).toBe("broken");
    expect(byId(3).verdict?.verdict).toBe("weakened");
    expect(byId(3).probe?.outcome).toBe("not_reproduced");
  });

  it("leaves nothing undecided and raises no false alarms", () => {
    for (const r of result.results) expect(r.verdict?.verdict).not.toBe("unknown");
    expect(byId(2).verdict?.verdict).toBe("holds");
    expect(byId(5).verdict?.verdict).toBe("holds");
    expect(card).toContain("PROVEN BROKEN");
    expect(card).not.toContain("Not decided");
  });

  it("gives the small model the step-by-step schema and a compact prompt", () => {
    const judge = provider.prompts.filter((p) => !p.system.startsWith("You write probe tests"));
    expect(judge.length).toBe(4);
    for (const p of judge) {
      expect(p.schema.slice(0, 3)).toEqual(["condition", "what_changed", "failure_case"]);
      expect(p.user).not.toContain("<before>");
    }
  });

  it("tells the probe writer how to import the test helpers from tests/beliefs/", () => {
    const probe = provider.prompts.find((p) => p.system.startsWith("You write probe tests"))!;
    expect(probe.user).toContain('tests/helpers.js: import from "../helpers.js"');
    expect(probe.user).toContain("export async function startApp");
  });
});
