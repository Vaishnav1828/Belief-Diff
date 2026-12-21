import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck } from "@belief-diff/core";
import { main } from "../src/main.js";
import { BELIEFS, smallModel } from "./recorded-model.js";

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
  }, 30_000);

  it("tells the probe writer how to import the test helpers from tests/beliefs/", () => {
    const probe = run.provider.prompts.find((p) => p.system.startsWith("You write probe tests"))!;
    expect(probe.user).toContain('tests/helpers.js: import from "../helpers.js"');
    expect(probe.user).toContain("export async function startApp");
    // The helper's own imports are shown too, so the seed users are visible and not invented.
    expect(probe.user).toContain('<test_helper path="src/db.js" import_from_probe="../../src/db.js">');
    expect(probe.user).toContain("export const SEED_USERS");
    expect(probe.system).toContain("Never invent emails");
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
