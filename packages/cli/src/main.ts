import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  snapshot,
  type BeliefResult,
  type ProviderName,
} from "@belief-diff/core";
import { renderCard, renderList } from "./card.js";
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
  bd check [--max N]   check beliefs against what changed since the checkpoint
  bd card              show the last check's results again, no model calls
  bd accept <id>       you no longer hold a broken belief: remove it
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
    const b = store.belief(id);
    if (!b || !store.removeBelief(id)) throw new Error(`No belief #${id}.`);
    out(`Accepted: you no longer believe "${b.text}". Removed #${id}.`);
  } finally {
    store.close();
  }
  return 0;
}

async function cmdCheck(cwd: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { max: { type: "string" } } });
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
    const result = await runCheck(root, store, {
      provider,
      maxJudged: values.max ? Number(values.max) : readConfig(root).maxJudged,
      onResult: (r) => {
        if (r.verdict && r.source !== "cache") out(`  #${r.belief.id} ${r.verdict.verdict} (${r.source})`);
      },
    });
    out("");
    out(renderCard({ baseline: result.baseline, changedCount: result.changed.length, results: result.results, totalBeliefs: total }));
  } finally {
    store.close();
  }
  return 0;
}

async function cmdCard(cwd: string): Promise<number> {
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    const baseline = store.baseline()!;
    const verdicts = new Map(store.latestVerdicts(baseline).map((v) => [v.beliefId, v]));
    const active = store.activeBeliefs();
    const results: BeliefResult[] = active.map((belief) => {
      const v = verdicts.get(belief.id);
      return v
        ? { belief, verdict: v.verdict, source: v.source === "static" ? "static" : "judge" }
        : { belief, skipped: "not touched by the change" };
    });
    const latest = [...verdicts.values()].sort((a, b) => b.id - a.id)[0];
    const changed = latest
      ? (await git(root, ["diff", "--name-only", baseline, latest.currentSha])).split("\n").filter(Boolean).length
      : 0;
    out(renderCard({ baseline, changedCount: changed, results, totalBeliefs: active.length }));
  } finally {
    store.close();
  }
  return 0;
}

async function cmdAck(cwd: string): Promise<number> {
  const root = await rootOrExplain(cwd);
  const store = openStore(root);
  try {
    const sha = await snapshot(root, "baseline");
    store.addCheckpoint(sha, "ack");
    store.setBaseline(sha);
    for (const b of store.beliefs()) store.setStatus(b.id, "unknown", sha);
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
        return await cmdCard(cwd);
      case "ack":
        return await cmdAck(cwd);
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
