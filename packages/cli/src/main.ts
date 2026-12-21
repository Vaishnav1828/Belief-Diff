import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  BeliefKind,
  BeliefStore,
  STORE_DIR,
  git,
  pinBelief,
  repoRoot,
  runCheck,
  failureLine,
  snapshot,
  storedResults,
  type ProviderName,
} from "@belief-diff/core";
import { acceptBelief, closeCard, logFix, pinProbe, reprobe, startFixRun, writeFixPrompt } from "./actions.js";
import { renderCard, renderList } from "./card.js";
import { exportSite } from "./export.js";
import { forgetProject, listProjects, registerProject } from "./registry.js";
import { startDashboard } from "./server.js";
import { cardState } from "./state.js";
import { providerFor, readConfig, writeConfig } from "./config.js";
import { hookLogTail, readStdin, runHook } from "./hooks.js";
import { installHooks, SETTINGS_FILE } from "./settings.js";

const HELP = `bd: Belief Diff, know what changed in what you know.

  bd init [--provider gemini|ollama|anthropic] [--model ID] [--no-hooks]
                       set up this repo: store, first checkpoint, Claude Code hooks
  bd pin "<belief>" [--kind KIND]
                       add a belief you hold (kinds: ${BeliefKind.options.join(", ")})
  bd list              show your beliefs and their status
  bd mute <id>         stop checking a belief (bd unmute <id> to undo)
  bd check [--max N] [--no-probes] [--again ID,...]
                       check beliefs against what changed since the checkpoint
  bd card [--json]     show the last check's results again, no model calls
                       (--json: the card as JSON, for editors and scripts)
  bd dashboard [--port N]
                       open the Belief Diff website: every project, its beliefs,
                       code changes and timeline, with Fix, Pin and Accept buttons
  bd export [--out DIR] [--all]
                       write the website as static files (for GitHub Pages);
                       --all includes every project, not only this one
  bd projects          list the repos the website shows (bd projects forget <path>)

  For a broken belief:
  bd fix <id> [--run]  write a repair prompt for your agent; --run starts Claude Code on it
  bd probe <id>        run the belief's probe test on the code as it is now (no model calls)
  bd pin <id>          save the belief's probe test in your repo as a real test
  bd accept <id>       you no longer hold the belief: remove it
  bd ack               close the card: the code as it is now becomes the checkpoint

  bd log               show recent hook activity

Hooks (called by Claude Code): bd hook prompt|extract|stop|session-start`;

function out(text: string) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

async function rootOrExplain(cwd: string): Promise<string> {
  try {
    return await repoRoot(cwd);
  } catch {
    throw new Error("Not inside a git repository. Belief Diff tracks a git repo: run `git init` first.");
  }
}

function openStore(root: string): BeliefStore {
  if (!existsSync(join(root, STORE_DIR, "beliefs.db"))) {
    throw new Error("Belief Diff isn't set up in this repo yet. Run: bd init");
  }
  return BeliefStore.open(root);
}

/** Keep .belief-diff/ and the local hook settings out of git without touching the repo's own .gitignore. */
async function excludeStore(root: string): Promise<void> {
  const gitDir = (await git(root, ["rev-parse", "--absolute-git-dir"])).trim();
  const exclude = join(gitDir, "info", "exclude");
  mkdirSync(join(gitDir, "info"), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  const lines = current.split(/\r?\n/);
  const wanted = [`${STORE_DIR}/`, SETTINGS_FILE.replace(/\\/g, "/")].filter((l) => !lines.includes(l));
  if (wanted.length > 0) {
    appendFileSync(exclude, `${current.endsWith("\n") || current === "" ? "" : "\n"}${wanted.join("\n")}\n`);
  }
}

function parseId(arg: string | undefined): number {
  const id = Number(String(arg ?? "").replace(/^#/, ""));
  if (!Number.isInteger(id) || id < 1) throw new Error("Give a belief id, like: bd mute 3");
  return id;
}

async function cmdInit(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { provider: { type: "string" }, model: { type: "string" }, "no-hooks": { type: "boolean" } },
  });
  const root = await rootOrExplain(cwd);
  const store = BeliefStore.open(root);
  try {
    await excludeStore(root);
    const config = readConfig(root);
    if (values.provider) config.provider = values.provider as ProviderName;
    if (values.model) config.model = values.model;
    writeConfig(root, config);
    const sha = await snapshot(root, "baseline");
    store.addCheckpoint(sha, "init");
    store.setBaseline(sha);
    registerProject(root);
    out(`Belief Diff is set up in ${root}`);
    out(`  store:      ${join(STORE_DIR, "beliefs.db")} (kept out of git)`);
    out(`  checkpoint: ${sha.slice(0, 7)}`);
    if (!values["no-hooks"]) {
      const bdScript = fileURLToPath(new URL("./bd.js", import.meta.url));
      installHooks(root, bdScript);
      out(`  hooks:      ${SETTINGS_FILE} (UserPromptSubmit, Stop, SessionStart)`);
    }
    out(`\nNext: pin what matters, for example\n  bd pin "students can only see their own orders"`);
  } finally {
    store.close();
  }
  return 0;
}

async function cmdPin(cwd: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { kind: { type: "string" } } });
  const text = positionals.join(" ");
  const kind = values.kind ? BeliefKind.parse(values.kind) : undefined;
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    if (/^#?\d+$/.test(text.trim())) {
      // `bd pin 3`: keep belief 3's probe test as a real test.
      const id = parseId(text.trim());
      const { path, passing } = pinProbe(root, store, id);
      out(`Pinned #${id} as a test: ${path}`);
      if (passing === false) out("  It fails on the code right now. Fix the belief first: bd fix " + id);
      out("  Commit it with your code so it guards every future change.");
      return 0;
    }
    const sha = await snapshot(root, "last-pin");
    const result = await pinBelief(root, store, sha, text, kind);
    if (result.added) {
      const b = result.belief;
      const anchors = b.anchors.map((a) => (a.symbol ? `${a.file}#${a.symbol}` : a.file)).join(", ");
      out(`Pinned #${b.id} (${b.kind}): ${b.text}`);
      out(anchors ? `  anchors: ${anchors}` : "  no anchors found: it will be checked against every change");
    } else {
      out(`Already tracked as #${result.existing?.id}: ${result.existing?.text}`);
    }
  } finally {
    store.close();
  }
  return 0;
}

async function cmdList(cwd: string): Promise<number> {
  const store = openStore(await rootOrExplain(cwd));
  try {
    out(renderList(store.beliefs()));
  } finally {
    store.close();
  }
  return 0;
}

async function cmdMute(cwd: string, args: string[], muted: boolean): Promise<number> {
  const id = parseId(args[0]);
  const store = openStore(await rootOrExplain(cwd));
  try {
    if (!store.setMuted(id, muted)) throw new Error(`No belief #${id}.`);
    store.addEvent({ kind: muted ? "mute" : "unmute", beliefId: id, title: `${muted ? "Muted" : "Unmuted"} #${id}` });
    out(`${muted ? "Muted" : "Unmuted"} #${id}.`);
  } finally {
    store.close();
  }
  return 0;
}

async function cmdAccept(cwd: string, args: string[]): Promise<number> {
  const id = parseId(args[0]);
  const store = openStore(await rootOrExplain(cwd));
  try {
    const text = acceptBelief(store, id);
    out(`Accepted: you no longer believe "${text}". Removed #${id}.`);
  } finally {
    store.close();
  }
  return 0;
}

async function cmdCheck(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { max: { type: "string" }, "no-probes": { type: "boolean" }, again: { type: "string" } },
  });
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    const total = store.activeBeliefs().length;
    if (total === 0) {
      out('No beliefs to check. Add one with: bd pin "..."');
      return 0;
    }
    const provider = providerFor(root);
    out(`Checking ${total} beliefs with ${provider.name}/${provider.modelFor("judge")}...`);
    const config = readConfig(root);
    const result = await runCheck(root, store, {
      provider,
      maxJudged: values.max ? Number(values.max) : config.maxJudged,
      recheck: values.again ? values.again.split(",").map((x) => parseId(x.trim())) : undefined,
      probes: values["no-probes"] ? false : config.probes,
      maxProbes: config.maxProbes,
      probeSettings: config.probe,
      onProgress: out,
      onResult: (r) => {
        if (r.verdict && !r.cached) out(`  #${r.belief.id} ${r.verdict.verdict} (${r.source})`);
        else if (r.error) out(`  #${r.belief.id} not decided: ${r.error}`);
      },
    });
    out("");
    out(renderCard({ baseline: result.baseline, changedCount: result.changed.length, results: result.results, totalBeliefs: total }));
  } finally {
    store.close();
  }
  return 0;
}

async function cmdCard(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" } } });
  const root = await rootOrExplain(cwd);
  if (values.json) {
    openStore(root).close();
    out(JSON.stringify(await cardState(root)));
    return 0;
  }
  const store = openStore(root);
  try {
    const { baseline, current, results } = storedResults(store);
    const changed = current
      ? (await git(root, ["diff", "--name-only", baseline, current])).split("\n").filter(Boolean).length
      : 0;
    out(renderCard({ baseline, changedCount: changed, results, totalBeliefs: results.length }));
  } finally {
    store.close();
  }
  return 0;
}

async function cmdProbe(cwd: string, args: string[]): Promise<number> {
  const id = parseId(args[0]);
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    out(`Running the probe test for #${id} on the code as it is now...`);
    const { run, probe } = await reprobe(root, store, id);
    if (run.passed) {
      out(`PASS  #${id} holds again: ${probe.checks || probe.path}`);
      out(`  Keep it as a real test: bd pin ${id}`);
      return 0;
    }
    out(`FAIL  #${id} is still broken${failureLine(run.output) ? `: ${failureLine(run.output)}` : "."}`);
    out("");
    out(run.output);
    return 1;
  } finally {
    store.close();
  }
}

async function cmdFix(cwd: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { run: { type: "boolean" } } });
  const id = parseId(positionals[0]);
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  let path: string;
  try {
    const written = writeFixPrompt(root, store, id);
    path = written.path;
    if (values.run) logFix(store, id, path);
    if (!values.run) {
      out(written.prompt);
      out(`Saved to ${path}. Paste it into your agent, or run: bd fix ${id} --run`);
      return 0;
    }
  } finally {
    store.close();
  }
  out(`Starting Claude Code on ${path}...\n`);
  const code = await startFixRun(root, path, (chunk) => process.stdout.write(chunk));
  if (code !== 0) return code;
  out(`\nDone. Check the fix with: bd probe ${id}`);
  return 0;
}

async function cmdDashboard(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { port: { type: "string" }, "no-open": { type: "boolean" } } });
  const root = await rootOrExplain(cwd);
  openStore(root).close();
  const { url } = await startDashboard(root, { port: values.port ? Number(values.port) : undefined });
  out(`Belief Diff dashboard: ${url}`);
  out("Press Ctrl+C to stop.");
  if (!values["no-open"]) openBrowser(url);
  // Keep running until Ctrl+C.
  await new Promise(() => undefined);
  return 0;
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => undefined).unref();
  } catch {
    // Opening a browser is a nicety; the URL is printed anyway.
  }
}

async function cmdExport(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { out: { type: "string" }, all: { type: "boolean" }, "keep-paths": { type: "boolean" }, "data-only": { type: "boolean" } },
  });
  const root = await rootOrExplain(cwd);
  openStore(root).close();
  registerProject(root);
  const { dir, projects } = await exportSite(root, {
    out: values.out ?? join(root, "belief-diff-site"),
    all: values.all,
    keepPaths: values["keep-paths"],
    dataOnly: values["data-only"],
  });
  out(`Wrote the Belief Diff website for ${projects.map((p) => p.name).join(", ")} to ${dir}`);
  out("  It's read-only and needs no server: open it with any static host, for example GitHub Pages.");
  out("  Local paths were replaced with . and ~ (add --keep-paths to keep them).");
  return 0;
}

async function cmdProjects(cwd: string, args: string[]): Promise<number> {
  if (args[0] === "forget") {
    const target = args[1] ? resolvePath(cwd, args[1]) : await rootOrExplain(cwd);
    out(forgetProject(target) ? `Forgot ${target}.` : `${target} wasn't in the list.`);
    return 0;
  }
  const list = listProjects();
  if (list.length === 0) {
    out("No projects yet. Run bd init in a repo.");
    return 0;
  }
  for (const p of list) out(`${p.slug.padEnd(24)} ${p.root}`);
  return 0;
}

async function cmdAck(cwd: string): Promise<number> {
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    const sha = await closeCard(root, store);
    out(`Card closed. New checkpoint ${sha.slice(0, 7)}: the next check compares against the code as it is now.`);
  } finally {
    store.close();
  }
  return 0;
}

export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case "init":
        return await cmdInit(cwd, rest);
      case "pin":
        return await cmdPin(cwd, rest);
      case "list":
      case "ls":
        return await cmdList(cwd);
      case "mute":
        return await cmdMute(cwd, rest, true);
      case "unmute":
        return await cmdMute(cwd, rest, false);
      case "accept":
        return await cmdAccept(cwd, rest);
      case "check":
        return await cmdCheck(cwd, rest);
      case "card":
        return await cmdCard(cwd, rest);
      case "probe":
        return await cmdProbe(cwd, rest);
      case "fix":
        return await cmdFix(cwd, rest);
      case "dashboard":
      case "ui":
        return await cmdDashboard(cwd, rest);
      case "ack":
        return await cmdAck(cwd);
      case "export":
        return await cmdExport(cwd, rest);
      case "projects":
        return await cmdProjects(cwd, rest);
      case "log":
        out(hookLogTail(await rootOrExplain(cwd)) || "No hook activity logged yet.");
        return 0;
      case "hook": {
        // Hooks must never break the session: find the root quietly and always exit 0.
        let root: string;
        try {
          root = await repoRoot(cwd);
        } catch {
          return 0;
        }
        if (!existsSync(join(root, STORE_DIR, "beliefs.db"))) return 0;
        const output = await runHook(rest[0] ?? "", root, await readStdin());
        if (output) out(output);
        return 0;
      }
      case undefined:
      case "help":
      case "--help":
      case "-h":
        out(HELP);
        return 0;
      default:
        out(`Unknown command "${command}".\n\n${HELP}`);
        return 1;
    }
  } catch (err) {
    process.stderr.write(`bd: ${(err as Error).message}\n`);
    return 1;
  }
}
