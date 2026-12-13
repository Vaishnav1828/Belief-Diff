import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BeliefStore,
  STORE_DIR,
  captureFromPrompt,
  cardItems,
  runCheck,
  snapshot,
  type Provider,
} from "@belief-diff/core";
import { headline } from "./card.js";
import { providerFor, readConfig } from "./config.js";

/** The JSON Claude Code sends a hook on stdin (only the fields we use). */
export interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  prompt?: string;
  source?: string;
  stop_hook_active?: boolean;
}

export interface HookContext {
  root: string;
  input: HookInput;
  /** Injected in tests. */
  provider?: Provider;
}

/** What a hook prints. `systemMessage` is shown to the developer and never enters Claude's context. */
export type HookOutput = { systemMessage: string } | undefined;

export function log(root: string, message: string): void {
  try {
    appendFileSync(join(root, STORE_DIR, "hook.log"), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never break a hook.
  }
}

/** UserPromptSubmit, synchronous and fast: snapshot the code and queue the prompt. */
export async function onPrompt({ root, input }: HookContext): Promise<HookOutput> {
  if (!input.prompt?.trim()) return undefined;
  const store = BeliefStore.open(root);
  try {
    const sha = await snapshot(root, "last-prompt");
    store.addCheckpoint(sha, "prompt");
    store.addPrompt(input.session_id ?? "unknown", input.prompt, sha);
  } finally {
    store.close();
  }
  return undefined;
}

/** UserPromptSubmit, in the background: turn queued prompts into beliefs. */
export async function onExtract({ root, provider }: HookContext): Promise<HookOutput> {
  const store = BeliefStore.open(root);
  let added = 0;
  try {
    for (const p of store.pendingPrompts()) {
      if (!store.claimPrompt(p.id)) continue;
      const results = await captureFromPrompt(root, store, p.checkpointSha, p.prompt, provider ?? providerFor(root));
      added += results.filter((r) => r.added).length;
    }
  } finally {
    store.close();
  }
  return added > 0 ? { systemMessage: `Belief Diff: +${added} belief${added === 1 ? "" : "s"}` } : undefined;
}

const LOCK_FILE = "check.lock";
const STALE_LOCK_MS = 20 * 60 * 1000;

/** One check at a time: Stop can fire again while a check is still running. */
function takeLock(root: string): boolean {
  const path = join(root, STORE_DIR, LOCK_FILE);
  if (existsSync(path) && Date.now() - statSync(path).mtimeMs < STALE_LOCK_MS) return false;
  writeFileSync(path, String(process.pid));
  return true;
}

function releaseLock(root: string): void {
  rmSync(join(root, STORE_DIR, LOCK_FILE), { force: true });
}

/** Stop, in the background: run the verification ladder against the baseline. */
export async function onStop({ root, input, provider }: HookContext): Promise<HookOutput> {
  if (input.stop_hook_active) return undefined;
  if (!takeLock(root)) {
    log(root, "stop: a check is already running, skipped");
    return undefined;
  }
  const store = BeliefStore.open(root);
  try {
    const config = readConfig(root);
    const result = await runCheck(root, store, {
      provider: provider ?? providerFor(root),
      maxJudged: config.maxJudged,
      probes: config.probes,
      maxProbes: config.maxProbes,
      probeSettings: config.probe,
    });
    const items = cardItems(result.results);
    return items.length > 0
      ? { systemMessage: `Belief Diff: ${headline(items.length, result.results.length)} Run \`bd dashboard\` (or \`bd card\`) to see them.` }
      : undefined;
  } finally {
    store.close();
    releaseLock(root);
  }
}

/** SessionStart: if beliefs broke while you were away, say so in two lines. No model calls. */
export async function onSessionStart({ root }: HookContext): Promise<HookOutput> {
  const store = BeliefStore.open(root);
  try {
    const baseline = store.baseline();
    if (!baseline) return undefined;
    const active = store.activeBeliefs();
    const broken = active.filter((b) => b.status === "broken" || b.status === "weakened");
    if (broken.length === 0) return undefined;
    const worst = broken.find((b) => b.criticality === "high") ?? broken[0]!;
    return {
      systemMessage:
        `Belief Diff: ${headline(broken.length, active.length)} Worst: "${worst.text}" (${worst.status}).\n` +
        "Run `bd dashboard` (or `bd card`) for the evidence.",
    };
  } finally {
    store.close();
  }
}

export const HOOKS = {
  prompt: onPrompt,
  extract: onExtract,
  stop: onStop,
  "session-start": onSessionStart,
} as const;

export type HookName = keyof typeof HOOKS;

export function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

/**
 * Run a hook. Never fails the developer's session: errors go to
 * .belief-diff/hook.log and the hook exits 0 with no output.
 */
export async function runHook(name: string, root: string, rawInput: string, provider?: Provider): Promise<string> {
  const handler = HOOKS[name as HookName];
  if (!handler) {
    log(root, `unknown hook "${name}"`);
    return "";
  }
  try {
    const input = rawInput.trim() ? (JSON.parse(rawInput) as HookInput) : {};
    const out = await handler({ root, input, provider });
    return out ? JSON.stringify(out) : "";
  } catch (err) {
    log(root, `${name}: ${(err as Error).stack ?? String(err)}`);
    return "";
  }
}

export function hookLogTail(root: string, lines = 20): string {
  const path = join(root, STORE_DIR, "hook.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").slice(-lines).join("\n") : "";
}
