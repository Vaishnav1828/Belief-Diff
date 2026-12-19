import { spawn } from "node:child_process";
import { resolveCommand, shellArgs } from "./model.js";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the bd CLI in the repo and collect its output. Every action goes through the CLI: no logic is copied here. */
export function runBd(
  setting: string | undefined,
  args: string[],
  cwd: string,
  onLine?: (line: string) => void,
): Promise<RunResult> {
  const { cmd, args: lead, shell } = resolveCommand(setting);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, shellArgs([...lead, ...args], shell), { cwd, shell, windowsHide: true, env: { ...process.env, FORCE_COLOR: "0" } });
    let stdout = "";
    let stderr = "";
    let partial = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!onLine) return;
      partial += chunk;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const l of lines) onLine(l);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        reject(
          new Error(
            `Couldn't start "${cmd}". Put bd on your PATH (in the belief-diff repo: npm link -w belief-diff) or set "beliefDiff.bdPath" to the full path of packages/cli/dist/bd.js.`,
          ),
        );
      } else reject(err);
    });
    child.on("close", (code) => {
      if (onLine && partial) onLine(partial);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** The last meaningful line of stderr: bd prints "bd: <message>" when it fails. */
export function errorLine(r: RunResult): string {
  if (/is not recognized as|command not found|: not found/.test(r.stderr)) {
    return 'Couldn\'t find the bd command. Put it on your PATH (in the belief-diff repo: npm link -w belief-diff) or set "beliefDiff.bdPath" to the full path of packages/cli/dist/bd.js.';
  }
  const lines = r.stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l));
  return (lines.find((l) => l.startsWith("bd: ")) ?? lines.at(-1) ?? r.stdout.trim().split(/\r?\n/).at(-1) ?? "bd failed.").replace(/^bd: /, "");
}
