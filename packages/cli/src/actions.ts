import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  STORE_DIR,
  failureLine,
  probeFile,
  rerunProbe,
  snapshot,
  storedResults,
  type BeliefResult,
  type BeliefStore,
  type ProbeRun,
  type StoredProbe,
  type Verdict,
} from "@belief-diff/core";
import { readConfig } from "./config.js";

/**
 * The three things you can do with a broken belief, shared by the CLI and
 * the dashboard: Accept it (you were wrong, or you're fine with the change),
 * Fix it (hand the agent a repair prompt), or Pin it (keep the probe as a
 * real test so no future change breaks it silently).
 */

export function resultFor(store: BeliefStore, id: number): BeliefResult {
  const r = storedResults(store).results.find((x) => x.belief.id === id);
  if (!r) throw new Error(`No active belief #${id}.`);
  return r;
}

function evidenceLines(v: Verdict): string[] {
  return v.evidence.map((e) => `- ${e.file}:${e.line} (${e.side === "after" ? "now" : "checkpoint"}): \`${e.snippet.trim()}\``);
}

/** The repair prompt handed to a coding agent. */
export function fixPrompt(r: BeliefResult, baseline: string): string {
  const b = r.belief;
  const v = r.verdict;
  if (!v || v.verdict === "holds") throw new Error(`Belief #${b.id} isn't broken, so there's nothing to fix.`);
  const lines = [
    `# Fix a broken belief (#${b.id})`,
    "",
    `The developer believes: "${b.text}"`,
    `It held at checkpoint ${baseline.slice(0, 7)}, and a recent change broke it.`,
    "",
    `Why: ${v.reason}`,
    ...(v.evidence.length > 0 ? ["", "Where:", ...evidenceLines(v)] : []),
    ...(v.counterexample ? ["", `Example: ${v.counterexample}`] : []),
  ];
  const p = r.probe;
  if (p && p.code) {
    lines.push(
      "",
      "## The probe test",
      "",
      `This test encodes the belief. It passed on the checkpoint${p.outcome === "proven" ? " and fails on the code now" : ""}. Its file is ${p.path}.`,
      "",
      "```js",
      p.code.trimEnd(),
      "```",
    );
    if (p.after && !p.after.passed) lines.push("", "Its output on the code now:", "", "```", p.after.output.slice(-2000), "```");
  }
  lines.push(
    "",
    "## What to do",
    "",
    "- Change the code so the belief holds again. Keep what the recent change was for (for example, keep a cache but make it safe) unless that's impossible.",
    "- Don't edit, skip or delete the probe test, and don't weaken the belief.",
    `- Check your fix: run \`bd probe ${b.id}\`, which runs the probe on your working copy.`,
    "- Keep the change small, and end with two sentences on what you changed.",
  );
  return lines.join("\n") + "\n";
}

/** Write the repair prompt to .belief-diff/fix-<id>.md and return its repo-relative path. */
export function writeFixPrompt(root: string, store: BeliefStore, id: number): { path: string; prompt: string } {
  const r = resultFor(store, id);
  const prompt = fixPrompt(r, store.baseline()!);
  const rel = `${STORE_DIR}/fix-${id}.md`;
  writeFileSync(join(root, STORE_DIR, `fix-${id}.md`), prompt);
  return { path: rel, prompt };
}

/**
 * Start Claude Code headless on the repair prompt. The prompt goes in a file
 * so nothing long has to survive shell quoting on Windows.
 */
export function startFixRun(root: string, promptPath: string, onOutput: (chunk: string) => void): Promise<number> {
  const win = process.platform === "win32";
  const q = (a: string) => (win && /\s/.test(a) ? `"${a}"` : a);
  const args = [
    "-p",
    `Read ${promptPath} and do what it says.`,
    "--permission-mode",
    "acceptEdits",
    "--allowedTools",
    "Bash(bd probe:*)",
    "Bash(npm test:*)",
    "Bash(npx vitest:*)",
  ].map(q);
  return new Promise((resolve) => {
    // On Windows `claude` is a .cmd, so it needs a shell; a shell gets one command line (DEP0190 otherwise).
    const child = win
      ? spawn(["claude", ...args].join(" "), { cwd: root, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
      : spawn("claude", args, { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => onOutput(String(d)));
    child.stderr.on("data", (d) => onOutput(String(d)));
    child.on("error", (err) => {
      onOutput(
        (err as NodeJS.ErrnoException).code === "ENOENT"
          ? "Claude Code (the `claude` command) isn't installed or isn't on PATH. Paste the prompt into your agent instead.\n"
          : `${err.message}\n`,
      );
      resolve(127);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** Run the belief's stored probe on the working copy as it is now. No model calls. */
export async function reprobe(
  root: string,
  store: BeliefStore,
  id: number,
): Promise<{ run: ProbeRun; probe: StoredProbe; status: "holds" | "broken" }> {
  const r = resultFor(store, id);
  const probe = r.probe && r.probe.code ? r.probe : store.latestProbe(id);
  if (!probe) {
    throw new Error(
      `Belief #${id} has no probe test yet. Probes are written by \`bd check\` for access and behaviour beliefs the judge says broke.`,
    );
  }
  const current = await snapshot(root, "current");
  const run = await rerunProbe(root, current, probe, readConfig(root).probe);
  store.updateProbeAfter(probe.id, current, run);
  const base: Verdict = r.verdict ?? {
    held_before: true,
    verdict: "broken",
    confidence: "high",
    evidence: [],
    reason: "",
    counterexample: null,
  };
  const verdict: Verdict = run.passed
    ? { ...base, verdict: "holds", reason: "The probe test passes on the code as it is now.", evidence: [], counterexample: null }
    : { ...base, verdict: "broken" };
  store.addVerdict(id, store.baseline()!, current, verdict, "probe");
  store.setStatus(id, verdict.verdict, current);
  store.addEvent({
    kind: "probe",
    beliefId: id,
    sha: current,
    title: run.passed ? `#${id} holds again: its probe test passes` : `#${id} is still broken: its probe test fails`,
    detail: run.passed ? undefined : failureLine(run.output),
  });
  return { run, probe: store.probe(probe.id)!, status: run.passed ? "holds" : "broken" };
}

/** Save the probe in the repo as a real test, and mark the belief as pinned. */
export function pinProbe(root: string, store: BeliefStore, id: number): { path: string; passing: boolean | undefined } {
  const r = resultFor(store, id);
  const probe = r.probe && r.probe.code ? r.probe : store.latestProbe(id);
  if (!probe) {
    throw new Error(`Belief #${id} has no probe test to pin yet. Run \`bd check\` first.`);
  }
  const file = probeFile(root, probe.path);
  mkdirSync(dirname(file), { recursive: true });
  const header = `// Belief Diff pinned this belief as a test: "${r.belief.text}"\n// It guards the belief against future changes. Delete it if you stop holding the belief.\n`;
  writeFileSync(file, probe.code.startsWith("// Belief Diff pinned") ? probe.code : header + probe.code);
  store.markPinned(id, `pinned as test ${probe.path}`);
  store.addEvent({ kind: "pin-test", beliefId: id, title: `#${id} pinned as a test`, detail: probe.path });
  return { path: probe.path, passing: probe.after?.passed };
}

export function acceptBelief(store: BeliefStore, id: number): string {
  const b = store.belief(id);
  if (!b || !store.removeBelief(id)) throw new Error(`No belief #${id}.`);
  store.addEvent({ kind: "accept", beliefId: id, title: `Accepted #${id}: no longer a belief`, detail: b.text });
  return b.text;
}

/** Note on the timeline that a fix run started for a belief. */
export function logFix(store: BeliefStore, id: number, promptPath: string): void {
  store.addEvent({ kind: "fix", beliefId: id, title: `Asked Claude Code to fix #${id}`, detail: promptPath });
}

/** Close the card: the code as it is now becomes the checkpoint. */
export async function closeCard(root: string, store: BeliefStore): Promise<string> {
  const sha = await snapshot(root, "baseline");
  store.addCheckpoint(sha, "ack");
  store.setBaseline(sha);
  for (const b of store.beliefs()) store.setStatus(b.id, "unknown", sha);
  store.addEvent({ kind: "ack", sha, title: `Card closed: new checkpoint ${sha.slice(0, 7)}` });
  return sha;
}
