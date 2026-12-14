import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEMO = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(DEMO, "..");
export const BD = join(REPO, "packages", "cli", "dist", "bd.js");
export const DEFAULT_DIR = resolve(REPO, "..", "canteen-demo");

/**
 * Run a command, print what runs, stop on failure. npm is a .cmd on Windows,
 * so it needs a shell there. Node warns (DEP0190) when a shell gets an args
 * array, so on Windows npm gets one command line; our npm args are fixed
 * words with no spaces or quotes.
 */
export function run(cmd, args, cwd, { quiet = false } = {}) {
  if (!quiet) console.log(`  > ${[cmd, ...args].join(" ")}`);
  const viaShell = process.platform === "win32" && cmd === "npm";
  const res = spawnSync(viaShell ? [cmd, ...args].join(" ") : cmd, viaShell ? [] : args, {
    cwd,
    stdio: quiet ? "pipe" : "inherit",
    shell: viaShell,
    windowsHide: true,
  });
  if (res.status !== 0) {
    if (quiet && res.stderr) process.stderr.write(res.stderr);
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${res.status ?? res.error?.message})`);
  }
  return String(res.stdout ?? "");
}

export function bd(args, cwd) {
  if (!existsSync(BD)) throw new Error(`Belief Diff isn't built yet. In ${REPO}, run: npm run build`);
  return run(process.execPath, ["--disable-warning=ExperimentalWarning", BD, ...args], cwd);
}

export function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
