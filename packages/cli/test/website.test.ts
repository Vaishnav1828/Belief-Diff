import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeliefStore, runCheck, type Provider, type StructuredRequest } from "@belief-diff/core";
import { exportSite, scrub } from "../src/export.js";
import { main } from "../src/main.js";
import { parseDiff, projectJson } from "../src/project.js";
import { listProjects, registerProject, slugFor } from "../src/registry.js";
import { startDashboard } from "../src/server.js";

const BEFORE = `export const MAX = 3;\nexport const listOrders = (orders, user) => orders.filter((o) => o.user === user);\n`;
const AFTER = `export const MAX = Number(process.env.MAX ?? 3);\nexport const listOrders = (orders, user) => orders.filter((o) => o.user === user);\n`;

const provider: Provider = {
  name: "gemini",
  modelFor: () => "fake",
  async generate<T>(_req: StructuredRequest<T>): Promise<T> {
    return {
      held_before: true,
      verdict: "weakened",
      confidence: "medium",
      evidence: [{ file: "src/orders.js", side: "after", line: 1, snippet: "Number(process.env.MAX ?? 3)" }],
      reason: "MAX now comes from an environment variable.",
      counterexample: null,
    } as T;
  },
};

let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "bd-site-"));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/orders.js"), BEFORE);
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=Asha", "-c", "user.email=a@x", "commit", "-qm", "First version");
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await main(["init", "--no-hooks"], repo);
  await main(["pin", "A student has at most `MAX` open orders", "--kind", "behaviour"], repo);
  writeFileSync(join(repo, "src/orders.js"), AFTER);
  git("-c", "user.name=Claude Code", "-c", "user.email=c@x", "commit", "-qam", "Limit from env");
  const store = BeliefStore.open(repo);
  try {
    await runCheck(repo, store, { provider, probes: false });
  } finally {
    store.close();
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("parseDiff", () => {
  it("reads files, statuses, renames and line numbers", () => {
    const files = parseDiff(
      [
        "diff --git a/src/a.js b/src/a.js",
        "index 1..2 100644",
        "--- a/src/a.js",
        "+++ b/src/a.js",
        "@@ -1,3 +1,3 @@ top",
        " one",
        "-two",
        "+TWO",
        " three",
        "\\ No newline at end of file",
        "diff --git a/lib/p.js b/services/p.js",
        "similarity index 90%",
        "rename from lib/p.js",
        "rename to services/p.js",
        "diff --git a/new.txt b/new.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/new.txt",
        "@@ -0,0 +1 @@",
        "+hi",
      ].join("\r\n"),
    );
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ["src/a.js", "modified", 1, 1],
      ["services/p.js", "renamed", 0, 0],
      ["new.txt", "added", 1, 0],
    ]);
    expect(files[1]!.oldPath).toBe("lib/p.js");
    expect(files[0]!.hunks[0]!.lines).toEqual([
      { t: " ", a: 1, b: 1, text: "one" },
      { t: "-", a: 2, text: "two" },
      { t: "+", b: 2, text: "TWO" },
      { t: " ", a: 3, b: 3, text: "three" },
    ]);
  });
});

describe("project data", () => {
  it("keeps ideas and code apart, and joins them in one timeline", async () => {
    const [ref] = listProjects(repo);
    const p = await projectJson(ref!);
    expect(p.slug).toBe(slugFor(ref!.name));
    expect(p.health).toBe("weakened");
    expect(p.beliefList).toHaveLength(1);
    expect(p.beliefList[0]!.history.map((h) => h.verdict)).toEqual(["weakened"]);
    expect(p.commitList.map((c) => [c.subject, c.author])).toEqual([
      ["Limit from env", "Claude Code"],
      ["First version", "Asha"],
    ]);
    expect(p.commitList[0]!.files[0]).toMatchObject({ path: "src/orders.js", additions: 1, deletions: 1 });
    expect(p.changes.files.map((f) => f.path)).toEqual(["src/orders.js"]);
    const kinds = p.timeline.map((e) => `${e.side}:${e.kind}`);
    expect(kinds).toContain("idea:belief");
    expect(kinds).toContain("idea:verdict");
    expect(kinds).toContain("idea:check");
    expect(kinds).toContain("code:commit");
    expect(kinds).toContain("code:checkpoint");
    // Newest first.
    const times = p.timeline.map((e) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(p.spark).toEqual([1]);
  });

  it("logs accept, mute and closing the card on the timeline", async () => {
    await main(["mute", "1"], repo);
    await main(["unmute", "1"], repo);
    await main(["accept", "1"], repo);
    await main(["ack"], repo);
    const p = await projectJson(listProjects(repo)[0]!);
    expect(p.accepted).toEqual([expect.objectContaining({ id: 1, text: "A student has at most `MAX` open orders" })]);
    const titles = p.timeline.map((e) => e.title);
    expect(titles).toContain("Muted #1");
    expect(titles).toContain("Accepted #1: no longer a belief");
    expect(titles.some((t) => t.startsWith("Card closed"))).toBe(true);
  });
});

describe("project list", () => {
  it("remembers repos from bd init and gives each a unique slug", () => {
    const other = mkdtempSync(join(tmpdir(), "bd-other-"));
    try {
      mkdirSync(join(other, ".belief-diff"));
      writeFileSync(join(other, ".belief-diff", "beliefs.db"), "");
      registerProject(other);
      registerProject(other);
      const list = listProjects(repo);
      expect(list[0]!.root).toBe(repo);
      expect(list.filter((p) => p.root === other)).toHaveLength(1);
      expect(new Set(list.map((p) => p.slug)).size).toBe(list.length);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("bd export", () => {
  it("writes data a static copy of the site reads, without local paths", async () => {
    const out = mkdtempSync(join(tmpdir(), "bd-export-"));
    try {
      const { projects } = await exportSite(repo, { out, dataOnly: true });
      const index = JSON.parse(readFileSync(join(out, "data", "projects.json"), "utf8"));
      expect(index.live).toBe(false);
      expect(index.projects[0].slug).toBe(projects[0]!.slug);
      const text = readFileSync(join(out, "data", `${projects[0]!.slug}.json`), "utf8");
      expect(text).not.toContain(repo);
      expect(JSON.parse(text).root).toBe(".");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("scrubs Windows paths too", () => {
    const json = JSON.stringify({ a: "C:\\Users\\nikhil\\canteen\\src\\x.js" });
    expect(scrub(json, "C:\\Users\\nikhil\\canteen")).toBe(JSON.stringify({ a: ".\\src\\x.js" }));
  });

  it("copies the built site when there is one", async () => {
    const dist = fileURLToPath(new URL("../../dashboard/dist/index.html", import.meta.url));
    if (!existsSync(dist)) return;
    const out = mkdtempSync(join(tmpdir(), "bd-export-"));
    try {
      await exportSite(repo, { out });
      expect(existsSync(join(out, "index.html"))).toBe(true);
      expect(existsSync(join(out, ".nojekyll"))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("website API", () => {
  it("lists projects and serves one project's full data", async () => {
    const { server, url } = await startDashboard(repo, { port: 0, provider });
    try {
      const index = await (await fetch(`${url}api/projects`)).json();
      expect(index.live).toBe(true);
      const slug = index.projects[0].slug;
      expect(index.projects[0].root).toBe(repo);
      const p = await (await fetch(`${url}api/projects/${slug}`)).json();
      expect(p.card.items[0].verdict.verdict).toBe("weakened");
      expect(p.provider).toBe("gemini/fake");
      expect((await fetch(`${url}api/projects/${slug}/beliefs/1/mute`, { method: "POST" })).status).toBe(403);
      const muted = await fetch(`${url}api/projects/${slug}/beliefs/1/mute`, { method: "POST", headers: { "X-Belief-Diff": "1" } });
      expect((await muted.json()).result.ok).toBe(true);
      expect((await fetch(`${url}api/projects/nope`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});
