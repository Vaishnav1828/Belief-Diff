import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, type Provider, type StructuredRequest } from "@belief-diff/core";
import { main } from "../../cli/src/main.js";
import { fakeWebview, recorded } from "./vscode-stub.js";
import { activate, type BeliefDiff } from "../src/extension.js";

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
let ext: BeliefDiff;
const BEFORE = `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];\nexport const listOrders = (user) => orders.filter((o) => o.user === user);\n`;
const AFTER = `const orders = [{ id: 1, user: "asha" }, { id: 2, user: "ben" }];\nlet cache;\nexport const listOrders = (user) => (cache ??= orders.filter((o) => o.user === user));\n`;
const settle = async () => {
  await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 200 && (ext as any).refreshing; i++) await new Promise((r) => setTimeout(r, 50));
};
const editorFor = (file: string, lineCount: number) => ({
  document: { uri: { fsPath: join(repo, file) }, lineCount },
  setDecorations: (type: unknown, opts: unknown[]) => recorded.decorations.set(type, opts),
});

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "bd-vscode-"));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", type: "module" }));
  writeFileSync(join(repo, "src/orders.js"), BEFORE);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await main(["init", "--no-hooks"], repo);
  await main(["pin", "Students can only see their own orders"], repo);
  write.mockRestore();
  writeFileSync(join(repo, "src/orders.js"), AFTER);
  const store = BeliefStore.open(repo);
  await runCheck(repo, store, { provider });
  store.close();

  recorded.folders = [{ uri: { fsPath: repo } }];
  recorded.config = { bdPath: BD };
  recorded.editors = [editorFor("src/orders.js", 3)];
  ext = activate({ subscriptions: [], extensionUri: { fsPath: "/ext" } } as any);
  await settle();
}, 60_000);

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe.skipIf(!existsSync(BD))("the extension on a repo with a broken belief", () => {
  it("reads the card through bd and turns the status bar red", () => {
    const s = ext.viewState();
    expect(s.card?.items[0]).toMatchObject({ id: 1, label: "PROVEN BROKEN" });
    expect(s.notSetUp).toBe(false);
    expect(recorded.status.text).toContain("1 belief broke");
    expect(recorded.status.backgroundColor).toBeTruthy();
  });

  it("serves the sidebar panel with a strict CSP and posts it the card", async () => {
    const webview = fakeWebview();
    ext.resolveWebviewView({ webview, onDidDispose: () => ({ dispose() {} }) } as any);
    expect(webview.html).toMatch(/Content-Security-Policy" content="default-src 'none'/);
    expect(webview.html).toContain("panel.js");
    await webview.handler!({ type: "ready" });
    expect(webview.posted.at(-1).state.card.items[0].text).toBe("Students can only see their own orders");
  });

  it("highlights the broken line in the editor and adds a CodeLens above it", () => {
    const [opts] = [...recorded.decorations.values()].filter((o) => o.length > 0);
    expect(opts).toHaveLength(1);
    expect(opts![0].range.startLine).toBe(2);
    expect(opts![0].hoverMessage.value).toContain("**Belief Diff: PROVEN BROKEN #1**");
    const lenses = ext.provideCodeLenses({ uri: { fsPath: join(repo, "src/orders.js") }, lineCount: 3 } as any);
    expect(lenses.map((l: any) => l.command.title)).toEqual([
      "$(error) Belief #1 PROVEN BROKEN: Students can only see their own orders",
      "$(wrench) Fix",
      "$(beaker) Re-run probe",
    ]);
  });

  it("leaves a review comment on the broken line, with the probe's proof", async () => {
    const live = recorded.threads.filter((t) => !t.disposed);
    expect(live).toHaveLength(1);
    const t = live[0];
    expect(t.uri.fsPath).toBe(join(repo, "src/orders.js"));
    expect(t.range.startLine).toBe(2);
    expect(t.label).toBe("Belief #1 PROVEN BROKEN");
    expect(t.contextValue).toBe("belief.probe");
    expect(t.canReply).toBe(false);
    const md = t.comments[0].body.value;
    expect(md).toContain("**PROVEN BROKEN** · belief #1");
    expect(md).toContain("### Students can only see their own orders");
    expect(md).toMatch(/Probe test:.*passed.*on checkpoint.*fails.* now: `AssertionError/);
    // The thread's Fix button finds its belief.
    recorded.quickPick = (items) => items.find((i: any) => i.id === "copy");
    recorded.clipboard = "";
    await recorded.commands.get("beliefDiff.thread.fix")!(t);
    expect(recorded.clipboard).toContain("# Fix a broken belief (#1)");
    recorded.quickPick = undefined;
  }, 30_000);

  it("puts an error in the Problems panel on the line that broke it", () => {
    expect([...recorded.diagnostics.keys()]).toEqual([join(repo, "src/orders.js").replace(/\\/g, "/")]);
    const list = [...recorded.diagnostics.values()][0]!;
    expect(list[0].severity).toBe(0);
    expect(list[0].range.startLine).toBe(2);
    expect(list[0].message).toContain("PROVEN BROKEN #1");
  });

  it("Fix copies the repair prompt: no paid tool needed", async () => {
    recorded.quickPick = (items) => items.find((i: any) => i.id === "copy");
    await recorded.commands.get("beliefDiff.fix")!(1);
    expect(existsSync(join(repo, ".belief-diff/fix-1.md"))).toBe(true);
    expect(recorded.clipboard).toContain("# Fix a broken belief (#1)");
  }, 30_000);

  it("Fix can send the prompt to VS Code's chat when it's there", async () => {
    recorded.allCommands = ["workbench.action.chat.open"];
    let offered: string[] = [];
    recorded.quickPick = (items) => ((offered = items.map((i: any) => i.id)), items.find((i: any) => i.id === "chat"));
    const webview = recorded.webviews[0];
    await webview.handler({ type: "action", action: "fix", id: 1 });
    expect(offered.slice(0, 2)).toEqual(["copy", "chat"]);
    const [command, args] = recorded.executed.find((e) => e[0] === "workbench.action.chat.open")!;
    expect(command).toBe("workbench.action.chat.open");
    expect(args.query).toContain("# Fix a broken belief (#1)");
    recorded.quickPick = undefined;
  }, 30_000);

  it("Re-run probe reports still broken, then Pin as test saves the probe once it passes", async () => {
    await recorded.commands.get("beliefDiff.probe")!(1);
    expect(recorded.warnings.at(-1)).toContain("FAIL #1 is still broken");
    writeFileSync(join(repo, "src/orders.js"), BEFORE);
    recorded.answers.push("Pin as test");
    await recorded.commands.get("beliefDiff.probe")!(1);
    // The notification's button starts the pin on its own, so wait for the test file to open, then for the refresh.
    await vi.waitFor(() => expect(recorded.opened.at(-1)).toMatch(/belief-1-.*\.test\.mjs$/), { timeout: 30_000, interval: 50 });
    await settle();
    expect(recorded.info.some((m) => m.includes("PASS #1 holds again"))).toBe(true);
    expect(recorded.opened.at(-1)).toMatch(/tests[\\/]beliefs[\\/]belief-1-.*\.test\.mjs$/);
    expect(ext.viewState().card?.fixed.map((i) => i.id)).toEqual([1]);
    expect(recorded.diagnostics.size).toBe(0);
    expect(recorded.status.backgroundColor).toBeUndefined();
    expect(recorded.threads.filter((t) => !t.disposed)).toHaveLength(0);
  }, 60_000);

  it("alerts and opens the card when a check finds a new break", async () => {
    writeFileSync(join(repo, "src/orders.js"), AFTER);
    const store = BeliefStore.open(repo);
    await runCheck(repo, store, { provider });
    store.close();
    const panels = recorded.webviews.length;
    await ext.refresh();
    expect(recorded.errors.at(-1)).toContain('Belief Diff caught a break: PROVEN BROKEN #1 "Students can only see their own orders"');
    expect(ext.viewState().justBroke).toEqual([1]);
    expect(recorded.webviews.length).toBe(panels + 1);
  }, 60_000);

  it("Accept asks first and does nothing when you say no", async () => {
    recorded.answers.push(undefined);
    await recorded.commands.get("beliefDiff.accept")!(1);
    const store = BeliefStore.open(repo);
    expect(store.belief(1)).toBeTruthy();
    store.close();
  });
});
