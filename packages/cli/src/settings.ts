import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Claude Code hooks, written to .claude/settings.local.json (not committed,
 * because the command holds an absolute path on this machine).
 */
export const SETTINGS_FILE = join(".claude", "settings.local.json");

/** Every command we install contains this, so re-running init replaces ours and leaves others alone. */
const MARKER = "belief-diff-hook";

interface HookHandler {
  type: "command";
  command: string;
  timeout?: number;
  async?: boolean;
}
interface MatcherGroup {
  matcher?: string;
  hooks: HookHandler[];
}
type HooksConfig = Record<string, MatcherGroup[]>;

function quote(path: string): string {
  return `"${path.replace(/"/g, '\\"')}"`;
}

/** The hooks Belief Diff needs, calling this CLI with the current Node binary. */
export function beliefDiffHooks(bdScript: string, nodePath = process.execPath): HooksConfig {
  const cmd = (event: string) => `${quote(nodePath)} ${quote(bdScript)} hook ${event} --${MARKER}`;
  return {
    UserPromptSubmit: [
      {
        hooks: [
          // Fast: save a checkpoint and queue the prompt. Prints nothing, so nothing enters Claude's context.
          { type: "command", command: cmd("prompt"), timeout: 20 },
          // Slow: extract beliefs from the prompt in the background.
          { type: "command", command: cmd("extract"), timeout: 300, async: true },
        ],
      },
    ],
    Stop: [{ hooks: [{ type: "command", command: cmd("stop"), timeout: 900, async: true }] }],
    SessionStart: [{ matcher: "startup|resume", hooks: [{ type: "command", command: cmd("session-start"), timeout: 20 }] }],
  };
}

function isOurs(group: MatcherGroup): boolean {
  return group.hooks.some((h) => h.command.includes(MARKER));
}

/** Merge our hooks into a settings object, replacing any earlier Belief Diff hooks and keeping everything else. */
export function mergeHooks(settings: Record<string, unknown>, ours: HooksConfig): Record<string, unknown> {
  const hooks = { ...((settings.hooks as HooksConfig | undefined) ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = groups.filter((g) => !isOurs(g));
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  for (const [event, groups] of Object.entries(ours)) hooks[event] = [...(hooks[event] ?? []), ...groups];
  return { ...settings, hooks };
}

/** Remove Belief Diff's hooks, leaving everything else. */
export function removeHooks(settings: Record<string, unknown>): Record<string, unknown> {
  return mergeHooks(settings, {});
}

export function installHooks(root: string, bdScript: string): string {
  const path = join(root, SETTINGS_FILE);
  const current = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(mergeHooks(current, beliefDiffHooks(bdScript)), null, 2) + "\n");
  return path;
}
