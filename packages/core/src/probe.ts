import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { z } from "zod";
import type { BeliefKind } from "./belief.js";
import { numbered, unifiedDiff, type FileChange } from "./diff.js";
import { git, listFiles, readAt } from "./git.js";
import type { Verdict } from "./judge.js";
import type { Provider } from "./providers/types.js";

/**
 * Step 4 of the ladder: probe tests. The model writes a small test that
 * encodes the belief. It runs on the checkpoint in a git worktree and must
 * pass there (a probe that fails on code where the belief held is wrong, so
 * it is thrown away). Then it runs on the new code. Passed before and fails
 * after means the belief is proven broken, not just likely broken.
 */

/** Kinds that probes are written for. Others are settled statically or by the judge. */
export const PROBE_KINDS: BeliefKind[] = ["access", "behaviour"];

export type ProbeOutcome =
  /** Passed on the checkpoint, failed on the new code. */
  | "proven"
  /** Passed on both, so the judge's verdict is not confirmed. */
  | "not_reproduced"
  /** Failed on the checkpoint even after a repair attempt, so it was thrown away. */
  | "invalid"
  /** Could not be generated or run. */
  | "error";

export interface ProbeRun {
  passed: boolean;
  /** The end of the test runner's output, colours stripped. */
  output: string;
  timedOut: boolean;
}

export interface ProbeResult {
  outcome: ProbeOutcome;
  /** Where the probe goes in the repo, forward slashes. */
  path: string;
  code: string;
  /** One sentence: what the probe asserts. */
  checks: string;
  before?: ProbeRun;
  after?: ProbeRun;
  attempts: number;
  error?: string;
}

export interface ProbeSettings {
  /**
   * Run the probe with this command instead of the detected test runner.
   * `{file}` is replaced with the probe's path, for example
   * ["npx", "vitest", "run", "{file}"].
   */
  command?: string[];
  /** Folder the probe is written to (and pinned into). */
  dir?: string;
  timeoutMs?: number;
}

export type RunnerKind = "vitest" | "node";

export interface ProbeTarget {
  runner: RunnerKind;
  /** Repo-relative path, forward slashes. */
  path: string;
}

const OUTPUT_LIMIT = 4000;
const DEFAULT_TIMEOUT_MS = 90_000;

// Finding where and how to write a probe

async function packageJson(cwd: string, sha: string): Promise<Record<string, any> | undefined> {
  const raw = await readAt(cwd, sha, "package.json");
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    return undefined;
  }
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "belief"
  );
}

/** Pick the test runner and the probe's file name from the repo's package.json and folders. */
export async function probeTarget(
  cwd: string,
  sha: string,
  belief: { id: number; text: string },
  settings: ProbeSettings = {},
): Promise<ProbeTarget> {
  const pkg = await packageJson(cwd, sha);
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const runner: RunnerKind = "vitest" in deps ? "vitest" : "node";
  const files = await listFiles(cwd, sha);
  const dir =
    settings.dir?.replace(/\\/g, "/").replace(/\/+$/, "") ??
    (files.some((f) => f.startsWith("tests/"))
      ? "tests/beliefs"
      : files.some((f) => f.startsWith("test/"))
        ? "test/beliefs"
        : "tests/beliefs");
  const ts = runner === "vitest" && files.includes("tsconfig.json");
  const ext = ts ? ".test.ts" : runner === "vitest" && pkg?.type === "module" ? ".test.js" : ".test.mjs";
  return { runner, path: `${dir}/belief-${belief.id}-${slug(belief.text)}${ext}` };
}

/** A file the example test imports, with the specifier the probe should use to import it. */
export interface ProbeImport {
  path: string;
  /** Relative import from the probe's own folder, for example "../helpers.js". */
  specifier: string;
  /** Contents for test helpers, so the model can call them correctly. Left out for app code. */
  content?: string;
}

/** An existing test in the repo, shown to the model so the probe matches the repo's style. */
async function exampleTest(
  cwd: string,
  sha: string,
  target: ProbeTarget,
  hints: { belief?: string; changed?: string[] } = {},
): Promise<{ path: string; content: string; imports: ProbeImport[] } | undefined> {
  const files = await listFiles(cwd, sha);
  const tests = files.filter(
    (f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) && !f.includes("node_modules/") && f !== target.path,
  );
  // Prefer a test that isn't itself a pinned probe, and the one closest to the
  // belief: named after a changed file (orders.js -> orders.test.js), then
  // sharing the belief's words. Small models copy the example closely.
  const stems = (hints.changed ?? []).map((p) => posix.basename(p).replace(/\.[^.]+$/, "").toLowerCase());
  const words = (hints.belief ?? "").toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const score = (f: string) => {
    const name = posix.basename(f).toLowerCase();
    return (
      (f.includes("/beliefs/") ? -10 : 0) +
      (stems.some((s) => name.startsWith(`${s}.`)) ? 5 : 0) +
      words.filter((w) => name.includes(w) || name.includes(w.replace(/s$/, ""))).length
    );
  };
  const pick = [...tests].sort((a, b) => score(b) - score(a))[0];
  if (!pick) return undefined;
  const content = await readAt(cwd, sha, pick);
  if (content === null) return undefined;
  return { path: pick, content: content.slice(0, 6000), imports: await probeImports(cwd, sha, pick, content, target, files) };
}

/**
 * The example test's relative imports, re-pointed from the probe's folder.
 * Small models copy the example's "./helpers.js" into a probe that lives one
 * folder deeper; spelling out "../helpers.js" (and showing the helper) fixes
 * most probes that failed on the checkpoint for a bad import.
 */
export async function probeImports(
  cwd: string,
  sha: string,
  examplePath: string,
  exampleContent: string,
  target: ProbeTarget,
  files: string[],
): Promise<ProbeImport[]> {
  const imports: ProbeImport[] = [];
  const seen = new Set<string>([examplePath]);
  const probeDir = posix.dirname(target.path);
  const testDir = posix.dirname(examplePath);
  let shown = 0;
  const visit = async (fromPath: string, content: string, depth: number) => {
    for (const m of content.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      const path = posix.normalize(posix.join(posix.dirname(fromPath), m[1]!));
      if (seen.has(path) || !files.includes(path)) continue;
      seen.add(path);
      let specifier = posix.relative(probeDir, path);
      if (!specifier.startsWith(".")) specifier = `./${specifier}`;
      const isTestCode = path.startsWith(`${testDir}/`) || /(^|\/)(tests?|__tests__)\//.test(path);
      // Show test helpers, and the files they import (where seed users and fixtures live),
      // so the model uses data that exists instead of inventing it.
      const show = (isTestCode || depth > 0) && shown < 4;
      const text = show ? ((await readAt(cwd, sha, path)) ?? undefined) : undefined;
      if (text !== undefined) shown++;
      imports.push({ path, specifier, content: text?.slice(0, 6000) });
      if (isTestCode && depth === 0 && text) await visit(path, text, depth + 1);
    }
  };
  await visit(examplePath, exampleContent, 0);
  return imports;
}

// Writing the probe

export const ProbeCode = z.object({
  /** The complete test file. */
  code: z.string(),
  /** One plain sentence: what the test asserts. */
  checks: z.string(),
});
export type ProbeCode = z.infer<typeof ProbeCode>;

const SYSTEM = `You write probe tests. A probe test turns one developer belief about a codebase into a small, runnable test.

The test must pass when the belief is true and fail when it is false. It will be run twice: on the checkpoint code (where the belief held) and on the new code (where a reviewer thinks it broke). It must pass on the checkpoint. A probe that fails there is thrown away.

Rules:
- Test the belief itself, not the diff. Write it so it would catch any change that breaks the belief, not only this one.
- Follow the counterexample when there is one: set up the exact situation it describes (for example, two different users making requests one after the other against the same running app) and assert what the belief says should happen.
- If test helpers are shown (<test_helper>), use them to start the app and log in, the way the existing test does, and import them with the path given in <imports_from_probe>.
- Use only users, ids and data that already exist: the ones the existing test uses, or the seed data shown. Never invent emails, names or ids.
- Every assertion must hold on the checkpoint. Check ids you created yourself in the test (for example: user B's list must not contain the id of the order user A just placed), not that two lists differ or that an error response is empty.
- Import the project's code with relative paths from the probe's own location. Use only Node built-ins and packages the project already depends on.
- No network except localhost. If you start a server, listen on port 0 and close it at the end. Use in-memory or temporary databases and temp folders, never the developer's real data.
- Keep it short: one to three test cases. Write assertion messages in plain words that say what went wrong, such as "student A got student B's order 42".
- Return the complete file in "code", with no Markdown fences.`;

const RUNNER_NOTES: Record<RunnerKind, string> = {
  vitest: `The repo uses Vitest. Import { describe, it, expect, beforeAll, afterAll } from "vitest". It runs with: vitest run <probe file>.`,
  node: `The repo has no test framework, so use Node's built-in runner: import test from "node:test" and assert from "node:assert/strict". It runs with: node --test <probe file>.`,
};

export interface ProbeInput {
  belief: { id: number; text: string; kind: BeliefKind };
  verdict: Verdict;
  changes: FileChange[];
  target: ProbeTarget;
  /** Unchanged files the code under test depends on. */
  context?: { path: string; content: string }[];
  example?: { path: string; content: string; imports?: ProbeImport[] };
  packageJson?: string;
  /** When a first attempt failed on the checkpoint: its code and output. */
  /** A code outline the probe should follow (from a lead). */
  outline?: string;
  /**
   * A previous attempt and what went wrong: it failed on the checkpoint
   * (so it was wrong), or it passed on the new code too (so it missed the change).
   */
  retry?: { code: string; output: string; kind?: "failed_before" | "passed_after" };
}

export function renderProbePrompt(input: ProbeInput, opts: { compact?: boolean } = {}): string {
  const parts: string[] = [];
  parts.push(`<belief kind="${input.belief.kind}">${input.belief.text}</belief>`);
  parts.push(`<reviewer_verdict verdict="${input.verdict.verdict}">${input.verdict.reason}</reviewer_verdict>`);
  if (input.verdict.counterexample) parts.push(`<counterexample>${input.verdict.counterexample}</counterexample>`);
  if (input.outline) {
    parts.push(`<test_outline>\nWrite the test by filling in this outline. Keep the steps, their order and the final assertion.\n${input.outline}\n</test_outline>`);
  }
  parts.push(`<probe_file path="${input.target.path}">${RUNNER_NOTES[input.target.runner]}</probe_file>`);
  if (input.packageJson) parts.push(`<file path="package.json">\n${input.packageJson}\n</file>`);
  if (input.example) {
    parts.push(`<existing_test path="${input.example.path}">\n${input.example.content}\n</existing_test>`);
    const imports = input.example.imports ?? [];
    if (imports.length > 0) {
      parts.push(
        `<imports_from_probe>\nThe probe lives in ${posix.dirname(input.target.path)}/, not next to the existing test, so import these with the paths given here:\n` +
          imports.map((i) => `- ${i.path}: import from "${i.specifier}"`).join("\n") +
          `\n</imports_from_probe>`,
      );
      for (const i of imports) {
        if (i.content) parts.push(`<test_helper path="${i.path}" import_from_probe="${i.specifier}">\n${i.content}\n</test_helper>`);
      }
    }
  }
  for (const change of input.changes) {
    parts.push(`<changed_file path="${change.path}">`);
    if (change.before === null) parts.push("<checkpoint>(file did not exist)</checkpoint>");
    // Compact (small models): the diff alone, which keeps the prompt short enough for a 7B model to follow.
    else if (!opts.compact) parts.push(`<checkpoint>\n${numbered(change.before)}\n</checkpoint>`);
    parts.push(`<diff>\n${unifiedDiff(change)}</diff>`);
    parts.push(`</changed_file>`);
  }
  for (const ctx of input.context ?? []) {
    parts.push(`<unchanged_file path="${ctx.path}">\n${ctx.content}\n</unchanged_file>`);
  }
  if (input.retry?.kind === "passed_after") {
    const at = input.verdict.evidence.find((e) => e.side === "after");
    parts.push(
      `<previous_attempt>\nThis probe passed on the checkpoint, which is good, but it PASSED on the new code too, so it does not test what the change did. Keep what made it pass on the checkpoint (the same helpers, users and setup), and change the steps to follow the ${input.outline ? "outline" : "counterexample"} exactly, in one test case` +
        (at ? `, so that the test goes through the changed code: ${at.file} line ${at.line}: ${at.snippet}` : "") +
        `.\n<code>\n${input.retry.code}\n</code>\n</previous_attempt>`,
    );
  } else if (input.retry) {
    parts.push(
      `<previous_attempt>\nThis probe FAILED on the checkpoint code, where the belief held, so it is wrong. Fix the test (not the belief) so it passes on the checkpoint and still checks the belief. Read the error: a failed login or lookup means the test used a user or id that doesn't exist, so use the ones from the existing test or the seed data.\n<code>\n${input.retry.code}\n</code>\n<output>\n${input.retry.output}\n</output>\n</previous_attempt>`,
    );
  }

  return parts.join("\n");
}

function stripFences(code: string): string {
  const m = /^\s*```[a-z]*\n([\s\S]*?)\n```\s*$/i.exec(code);
  return (m ? m[1]! : code).trim() + "\n";
}

const SMALL_MODEL_REPLY = `

Reply with the complete test file in one \`\`\`js code block, and nothing else in the block. After the block, write one line that starts with "CHECKS:" and says in plain words what the test asserts.`;

/** The test file from a plain-text reply: the longest fenced block, or the whole reply if it has none. */
export function parseProbeReply(reply: string): ProbeCode {
  const blocks = [...reply.matchAll(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const code = blocks.sort((a, b) => b.length - a.length)[0] ?? reply;
  if (!/\b(test|it)\s*\(/.test(code)) throw new Error("The model's reply had no test in it.");
  const checks =
    /^\s*CHECKS:\s*(.+)$/im.exec(reply)?.[1] ??
    /\b(?:it|test)\s*\(\s*["'`]([^"'`]+)["'`]/.exec(code)?.[1] ??
    "the belief";
  return { code: code.trim() + "\n", checks: checks.trim() };
}

export async function writeProbe(input: ProbeInput, provider: Provider): Promise<ProbeCode> {
  // Small local models write code far better as plain text than as an
  // escaped JSON string: qwen2.5-coder:7b looped inside the JSON until
  // Ollama aborted it ("token repeat limit reached").
  if (provider.smallModel && provider.generateText) {
    const reply = await provider.generateText({
      role: "judge",
      system: SYSTEM.replace(/\n- Return the complete file in "code", with no Markdown fences\.$/, "") + SMALL_MODEL_REPLY,
      user: renderProbePrompt(input, { compact: true }),
    });
    return parseProbeReply(reply);
  }
  const out = await provider.generate({
    role: "judge",
    system: SYSTEM,
    user: renderProbePrompt(input),
    schema: ProbeCode,
    effort: "high",
  });
  return { code: stripFences(out.code), checks: out.checks.trim() };
}

// Running the probe

/**
 * Throwaway git worktrees, one per snapshot, so probes run on the checkpoint
 * and the new code without touching the developer's working copy. The
 * repo's node_modules is linked in (a junction on Windows, which needs no
 * admin rights) so the probe can import the project's dependencies.
 */
export class ProbeSandbox {
  private readonly trees = new Map<string, string>();
  private readonly base: string;

  constructor(private readonly root: string) {
    this.base = mkdtempSync(join(tmpdir(), "belief-diff-probe-"));
  }

  async tree(sha: string): Promise<string> {
    const existing = this.trees.get(sha);
    if (existing) return existing;
    const dir = join(this.base, sha.slice(0, 12));
    await git(this.root, ["worktree", "add", "--detach", "--force", dir, sha]);
    const modules = join(this.root, "node_modules");
    if (existsSync(modules) && !existsSync(join(dir, "node_modules"))) {
      symlinkSync(modules, join(dir, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    }
    this.trees.set(sha, dir);
    return dir;
  }

  async dispose(): Promise<void> {
    for (const dir of this.trees.values()) {
      // Remove the link first so nothing below can follow it into the real node_modules.
      try {
        unlinkSync(join(dir, "node_modules"));
      } catch {
        // Not linked.
      }
      try {
        await git(this.root, ["worktree", "remove", "--force", dir]);
      } catch {
        // Fall through to the prune below.
      }
    }
    this.trees.clear();
    rmSync(this.base, { recursive: true, force: true });
    await git(this.root, ["worktree", "prune"]).catch(() => undefined);
  }
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function tail(text: string): string {
  const clean = text.replace(ANSI, "").replace(/\r\n/g, "\n").trim();
  return clean.length > OUTPUT_LIMIT ? `...\n${clean.slice(-OUTPUT_LIMIT)}` : clean;
}

/** Vitest's command-line entry, run with this Node so it works the same on Windows (no .cmd shims). */
function vitestEntry(dir: string): string {
  const pkgDir = join(dir, "node_modules", "vitest");
  try {
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vitest;
    if (bin) return join(pkgDir, bin);
  } catch {
    // Fall back to the usual location.
  }
  return join(pkgDir, "vitest.mjs");
}

function commandFor(target: ProbeTarget, dir: string, settings: ProbeSettings): { cmd: string; args: string[]; shell: boolean } {
  if (settings.command && settings.command.length > 0) {
    const [cmd, ...args] = settings.command.map((a) => a.replace("{file}", target.path));
    // Custom commands are often npx/npm, which are .cmd files on Windows.
    return { cmd: cmd!, args, shell: process.platform === "win32" };
  }
  if (target.runner === "vitest") {
    const entry = vitestEntry(dir);
    return { cmd: process.execPath, args: [entry, "run", target.path, "--reporter=verbose"], shell: false };
  }
  return { cmd: process.execPath, args: ["--test", "--test-reporter=spec", target.path], shell: false };
}

function exec(cmd: string, args: string[], cwd: string, shell: boolean, timeoutMs: number): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    // A shell gets one command line: Node warns (DEP0190) when it gets an args array.
    const child = spawn(shell ? [cmd, ...args].join(" ") : cmd, shell ? [] : args, {
      cwd,
      shell,
      windowsHide: true,
      env: { ...process.env, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", NODE_ENV: "test", NODE_NO_WARNINGS: "1" },
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (err) => {
      output += `\n${err.message}`;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

/** Write the probe into the snapshot's worktree, run it, then delete it again. */
export async function runProbeAt(
  sandbox: ProbeSandbox,
  sha: string,
  target: ProbeTarget,
  code: string,
  settings: ProbeSettings = {},
): Promise<ProbeRun> {
  const dir = await sandbox.tree(sha);
  const file = join(dir, ...target.path.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, code);
  try {
    const { cmd, args, shell } = commandFor(target, dir, settings);
    const res = await exec(cmd, args, dir, shell, settings.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    return {
      passed: res.code === 0 && !res.timedOut,
      output: tail(res.timedOut ? `${res.output}\n(timed out)` : res.output),
      timedOut: res.timedOut,
    };
  } finally {
    rmSync(file, { force: true });
  }
}

export interface ProveOptions {
  provider: Provider;
  settings?: ProbeSettings;
  /** Reuse worktrees across beliefs in one check. One is made (and disposed) when missing. */
  sandbox?: ProbeSandbox;
  /** Tries at a probe that passes on the checkpoint. Each try is one model call. */
  maxAttempts?: number;
}

export interface ProveInput {
  belief: { id: number; text: string; kind: BeliefKind };
  verdict: Verdict;
  baseline: string;
  current: string;
  changes: FileChange[];
  context?: { path: string; content: string }[];  /** A code outline the probe should follow (from a lead). */
  outline?: string;
}

/** Write a probe for a belief the judge thinks broke, and run it before and after. */
export async function proveBelief(cwd: string, input: ProveInput, opts: ProveOptions): Promise<ProbeResult> {
  const settings = opts.settings ?? {};
  const target = await probeTarget(cwd, input.baseline, input.belief, settings);
  const ownSandbox = !opts.sandbox;
  const sandbox = opts.sandbox ?? new ProbeSandbox(cwd);
  // Small local models get one more try: their replies break off more often.
  const maxAttempts = opts.maxAttempts ?? (opts.provider.smallModel ? 3 : 2);
  const pkg = await readAt(cwd, input.baseline, "package.json");
  const example = await exampleTest(cwd, input.baseline, target, {
    belief: input.belief.text,
    changed: input.changes.map((c) => c.path),
  });
  // A small model's probe that passes on both sides often just missed the
  // changed code (it tested GET /orders/:id when the cache was on GET /orders),
  // so it gets another try with that said. Hosted models keep "not confirmed".
  const retryIfMissed = opts.provider.smallModel === true;
  let probe: ProbeCode | undefined;
  let before: ProbeRun | undefined;
  let after: ProbeRun | undefined;
  /** The last probe that passed on the checkpoint, kept in case a later try is worse. */
  let valid: { probe: ProbeCode; before: ProbeRun; after: ProbeRun } | undefined;
  let retry: ProbeInput["retry"];
  let attempts = 0;
  try {
    let writeError: unknown;
    while (attempts < maxAttempts) {
      attempts++;
      let next: ProbeCode;
      try {
        next = await writeProbe(
          {
            belief: input.belief,
            verdict: input.verdict,
            changes: input.changes,
            target,
            context: input.context,
            example,
            packageJson: pkg ?? undefined,
            outline: input.outline,
            retry,
          },
          opts.provider,
        );
      } catch (err) {
        // A reply that broke off or had no test in it: try again, it costs one call.
        writeError = err;
        continue;
      }
      probe = next;
      after = undefined;
      before = await runProbeAt(sandbox, input.baseline, target, probe.code, settings);
      if (!before.passed) {
        retry = { kind: "failed_before", code: probe.code, output: before.output };
        continue;
      }
      after = await runProbeAt(sandbox, input.current, target, probe.code, settings);
      valid = { probe, before, after };
      if (!after.passed || !retryIfMissed) break;
      retry = { kind: "passed_after", code: probe.code, output: after.output };
    }
    if (valid) {
      return {
        outcome: valid.after.passed ? "not_reproduced" : "proven",
        path: target.path,
        code: valid.probe.code,
        checks: valid.probe.checks,
        before: valid.before,
        after: valid.after,
        attempts,
      };
    }
    if (!probe || !before) throw writeError ?? new Error("No probe was written.");
    return { outcome: "invalid", path: target.path, code: probe.code, checks: probe.checks, before, attempts };
  } catch (err) {
    return {
      outcome: "error",
      path: target.path,
      code: probe?.code ?? "",
      checks: probe?.checks ?? "",
      before,
      attempts,
      error: (err as Error).message,
    };
  } finally {
    if (ownSandbox) await sandbox.dispose();
  }
}

/** Run a probe that was already written, for example after a fix, on one snapshot. No model calls. */
export async function rerunProbe(
  cwd: string,
  sha: string,
  probe: { path: string; code: string },
  settings: ProbeSettings = {},
): Promise<ProbeRun> {
  const sandbox = new ProbeSandbox(cwd);
  try {
    const runner: RunnerKind = (await usesVitest(cwd, sha)) ? "vitest" : "node";
    return await runProbeAt(sandbox, sha, { runner, path: probe.path }, probe.code, settings);
  } finally {
    await sandbox.dispose();
  }
}

async function usesVitest(cwd: string, sha: string): Promise<boolean> {
  const pkg = await packageJson(cwd, sha);
  return "vitest" in { ...pkg?.dependencies, ...pkg?.devDependencies };
}

/** The line of test output that says what failed, such as the assertion message. */
export function failureLine(output: string): string | undefined {
  const lines = output.split("\n").map((l) => l.trim());
  const hit =
    lines.find((l) => /^(AssertionError|Error|TypeError|ReferenceError)\b.*:/.test(l)) ??
    lines.find((l) => /AssertionError|expected .* to /i.test(l)) ??
    lines.find((l) => /^(FAIL|✖|×|not ok)\b/.test(l));
  return hit?.replace(/^AssertionError \[ERR_ASSERTION\]/, "AssertionError").slice(0, 200);
}

/** Repo-relative probe path to an OS path under root. */
export function probeFile(root: string, path: string): string {
  return join(root, ...posix.normalize(path).split("/"));
}
