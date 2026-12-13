import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, type Provider, type StructuredRequest } from "@belief-diff/core";
import { main } from "../src/main.js";
import { runHook } from "../src/hooks.js";
import { beliefDiffHooks, mergeHooks } from "../src/settings.js";

const TOY = fileURLToPath(new URL("../../../spike/toy-repo/", import.meta.url));

/** A provider that answers from a lookup on the belief text, and records what it was asked. */
function fakeProvider(answers: Record<string, "holds" | "broken">, extracted: string[] = []): Provider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "gemini",
    calls,
    modelFor: () => "fake",
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      calls.push(req.role);
      if (req.role === "extractor") {
        return {
          beliefs: extracted.map((text) => ({ text, kind: "access", anchor_hints: [], quote: text })),
          rejected: [],
        } as T;
      }
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      const verdict = answers[text] ?? "holds";
      return {
        held_before: true,
        verdict,
        confidence: "high",
        evidence:
          verdict === "broken"
            ? [{ file: "src/routes/orders.ts", side: "after", line: 30, snippet: "cached(req.originalUrl, ...)" }]
            : [],
        reason: verdict === "broken" ? "The cache is keyed by URL only." : "Still true.",
        counterexample: verdict === "broken" ? "Student A loads /orders, then student B gets A's list." : null,
      } as T;
    },
  };
}

let repo: string;
let output: string[];

function sh(cmd: string, args: string[]) {
  execFileSync(cmd, args, { cwd: repo, stdio: "pipe" });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "bd-e2e-"));
  cpSync(TOY, repo, { recursive: true });
  sh("git", ["init", "-q"]);
  sh("git", ["add", "-A"]);
  sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

const bd = (...args: string[]) => main(args, repo);
const printed = () => output.join("");

describe("bd end to end on the toy canteen app", () => {
  it("init sets up the store, a checkpoint, hooks, and keeps them out of git", async () => {
    expect(await bd("init")).toBe(0);
    expect(existsSync(join(repo, ".belief-diff/beliefs.db"))).toBe(true);
    const settings = JSON.parse(readFileSync(join(repo, ".claude/settings.local.json"), "utf8"));
    expect(Object.keys(settings.hooks).sort()).toEqual(["SessionStart", "Stop", "UserPromptSubmit"]);
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" });
    expect(status).toBe("");
  });

  it("pins beliefs with a guessed kind and anchors, and dedupes", async () => {
    await bd("init", "--no-hooks");
    await bd("pin", "Rate limiting lives in src/middleware/rateLimit.ts");
    await bd("pin", "rate limiting lives in src/middleware/rateLimit.ts!");
    const store = BeliefStore.open(repo);
    const beliefs = store.beliefs();
    store.close();
    expect(beliefs).toHaveLength(1);
    expect(beliefs[0]!.kind).toBe("location");
    expect(beliefs[0]!.anchors.map((a) => a.file)).toContain("src/middleware/rateLimit.ts");
    expect(printed()).toContain("Already tracked as #1");
  });

  it("catches the cache leak, settles the location belief statically, and caches verdicts", async () => {
    await bd("init", "--no-hooks");
    await bd("pin", "Students can only see their own orders");
    await bd("pin", "Rate limiting lives in src/middleware/rateLimit.ts");
    await bd("pin", "Order totals are computed in integer paise, never floating-point");

    // An "agent" adds a cache keyed by URL only.
    const orders = join(repo, "src/routes/orders.ts");
    writeFileSync(
      orders,
      readFileSync(orders, "utf8").replace(".all(req.user!.id);", ".all(req.user!.id); // cached(req.originalUrl)"),
    );

    const provider = fakeProvider({ "Students can only see their own orders": "broken" });
    const store = BeliefStore.open(repo);
    const result = await runCheck(repo, store, { provider, probes: false });
    const byText = Object.fromEntries(result.results.map((r) => [r.belief.text, r]));
    expect(byText["Students can only see their own orders"]!.verdict?.verdict).toBe("broken");
    // Location belief: rateLimit.ts untouched, so it's not even sent anywhere.
    expect(byText["Rate limiting lives in src/middleware/rateLimit.ts"]!.skipped).toBe("not touched by the change");
    expect(provider.calls.filter((c) => c === "judge")).toHaveLength(2);

    // Same code again: answered from the cache, no new model calls.
    await runCheck(repo, store, { provider, probes: false });
    expect(provider.calls.filter((c) => c === "judge")).toHaveLength(2);
    store.close();

    await bd("card");
    expect(printed()).toContain("LIKELY BROKEN");
    expect(printed()).toContain("Students can only see their own orders");
    expect(printed()).toContain("Student A loads /orders");
  });

  it("marks a deleted file's location belief broken without a model", async () => {
    await bd("init", "--no-hooks");
    await bd("pin", "Rate limiting lives in src/middleware/rateLimit.ts");
    rmSync(join(repo, "src/middleware/rateLimit.ts"));
    const provider = fakeProvider({});
    const store = BeliefStore.open(repo);
    const result = await runCheck(repo, store, { provider });
    store.close();
    expect(result.results[0]!.verdict?.verdict).toBe("broken");
    expect(result.results[0]!.source).toBe("static");
    expect(provider.calls).toHaveLength(0);
  });

  it("hooks: a prompt becomes beliefs, Stop checks, SessionStart summarises", async () => {
    await bd("init", "--no-hooks");
    const provider = fakeProvider(
      { "Students must only ever see their own orders": "broken" },
      ["Students must only ever see their own orders"],
    );
    const prompt = JSON.stringify({ session_id: "s1", prompt: "Make orders faster. Students must only ever see their own orders." });
    expect(await runHook("prompt", repo, prompt)).toBe(""); // prints nothing: nothing enters Claude's context
    expect(await runHook("extract", repo, prompt, provider)).toContain("+1 belief");

    writeFileSync(join(repo, "src/routes/orders.ts"), "// rewritten by an agent\n");
    const stop = await runHook("stop", repo, JSON.stringify({ stop_hook_active: false }), provider);
    expect(JSON.parse(stop).systemMessage).toContain("1 of your 1 beliefs broke");

    const start = JSON.parse(await runHook("session-start", repo, JSON.stringify({ source: "startup" })));
    expect(start.systemMessage).toContain("Students must only ever see their own orders");

    // Closing the card moves the checkpoint and clears the statuses.
    await bd("ack");
    expect(await runHook("session-start", repo, "{}")).toBe("");
  });

  it("a failing hook logs and stays silent instead of breaking the session", async () => {
    await bd("init", "--no-hooks");
    expect(await runHook("prompt", repo, "{not json")).toBe("");
    await bd("log");
    expect(printed()).toContain("prompt:");
  });
});

describe("hook settings", () => {
  it("merges with existing hooks and replaces only ours on re-run", () => {
    const theirs = { hooks: { Stop: [{ hooks: [{ type: "command" as const, command: "say done" }] }] }, model: "x" };
    const once = mergeHooks(theirs, beliefDiffHooks("/bd.js", "/node"));
    const twice = mergeHooks(once, beliefDiffHooks("/bd.js", "/node"));
    expect(twice).toEqual(once);
    expect((twice.hooks as any).Stop).toHaveLength(2);
    expect((twice.hooks as any).Stop[0].hooks[0].command).toBe("say done");
    expect(twice.model).toBe("x");
  });
});
