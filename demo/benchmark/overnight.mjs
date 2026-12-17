// Run the whole benchmark on a free local model, unattended, and put the
// numbers in the README. Made for an overnight run on a laptop.
//
//   node demo/benchmark/overnight.mjs
//   node demo/benchmark/overnight.mjs --model qwen2.5-coder:14b
//   node demo/benchmark/overnight.mjs --no-spike
//
// What it does, in order:
//   1. checks Node, the build, the demo app's packages and Ollama (installs or builds what's missing)
//   2. keeps the computer awake while it runs (Windows and macOS)
//   3. runs the 30 benchmark cases, continuing an unfinished run if there is one
//   4. if Ollama stops answering, waits and carries on (up to 10 times)
//   5. runs the gate 1 spike on the same model (30 calls), unless --no-spike
//   6. writes the numbers into README.md and demo/benchmark/RESULTS.md
//
// Stop it any time with Ctrl+C. Run the same command again and it carries on
// from the last finished case.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newest } from "./fill-readme.mjs";
import { summarize } from "./report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const CANTEEN = join(REPO, "demo", "canteen");
const TOTAL = readdirSync(join(HERE, "cases")).length;
const win = process.platform === "win32";

const args = process.argv.slice(2);
const argValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const model = argValue("--model") ?? process.env.BELIEF_DIFF_MODEL ?? "qwen2.5-coder:7b";
const host = (process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(/\/$/, "");
const providerLabel = `ollama/${model}`;

const say = (msg) => console.log(`\n[overnight ${new Date().toLocaleTimeString()}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run a command with its output shown; resolves to its exit code. */
function run(cmd, cmdArgs, cwd = REPO) {
  return new Promise((done) => {
    // npm is a .cmd on Windows, so it needs a shell, and Node wants one command line for that (DEP0190).
    const viaShell = win && cmd === "npm";
    const child = viaShell
      ? spawn([cmd, ...cmdArgs].join(" "), { cwd, stdio: "inherit", shell: true })
      : spawn(cmd, cmdArgs, { cwd, stdio: "inherit" });
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", (err) => {
      console.error(err.message);
      done(1);
    });
  });
}

async function ollamaModels() {
  try {
    const res = await fetch(`${host}/api/tags`);
    if (!res.ok) return undefined;
    return (await res.json()).models.map((m) => m.name);
  } catch {
    return undefined;
  }
}

/** Waits for Ollama to answer, up to `minutes`. */
async function waitForOllama(minutes) {
  for (let i = 0; i < minutes * 2; i++) {
    if (await ollamaModels()) return true;
    await sleep(30_000);
  }
  return false;
}

/** Ask the OS not to sleep while this runs. The helper process exits with us. */
function keepAwake() {
  if (win) {
    const script =
      "$s='[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';" +
      "$t=Add-Type -MemberDefinition $s -Name Awake -Namespace BeliefDiff -PassThru;" +
      `while ($true) { [void]$t::SetThreadExecutionState(0x80000001); if (-not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Seconds 30 }`;
    // -EncodedCommand (UTF-16LE base64) avoids every quoting rule between Node and PowerShell.
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    return () => child.kill();
  }
  if (process.platform === "darwin") {
    const child = spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => {});
    return () => child.kill();
  }
  return () => {};
}

function loadRun(dir) {
  return JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
}

async function main() {
  // 1. Prerequisites
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Node 22.13 or newer is needed; this is ${process.versions.node}.`);
  if (!existsSync(join(REPO, "packages", "core", "dist", "index.js"))) {
    say("Building Belief Diff (npm run build)...");
    if ((await run("npm", ["run", "build"])) !== 0) throw new Error("npm run build failed. Run npm ci first, then try again.");
  }
  if (!existsSync(join(CANTEEN, "node_modules", "vitest"))) {
    say("Installing the demo app's packages (npm ci in demo/canteen)...");
    if ((await run("npm", ["ci", "--no-audit", "--no-fund"], CANTEEN)) !== 0) throw new Error("npm ci in demo/canteen failed.");
  }
  let models = await ollamaModels();
  if (!models) throw new Error(`Can't reach Ollama at ${host}. Start the Ollama app (or run: ollama serve), then run this again.`);
  if (!models.some((m) => m === model || m === `${model}:latest`)) {
    say(`Ollama doesn't have ${model} yet. Pulling it (a few GB)...`);
    if ((await run("ollama", ["pull", model])) !== 0) throw new Error(`ollama pull ${model} failed.`);
  }

  const stopAwake = keepAwake();
  try {
    // 2. The benchmark, continuing an unfinished run of the same model
    const resultsRoot = join(HERE, "results");
    for (let attempt = 1; ; attempt++) {
      const existing = newest(resultsRoot, "results.json", (d) => loadRun(d).provider === providerLabel);
      const doneCases = existing ? loadRun(existing).cases.length : 0;
      if (existing && doneCases >= TOTAL) {
        say(`All ${TOTAL} benchmark cases are done (${existing}).`);
        break;
      }
      say(
        existing
          ? `Continuing the benchmark: ${doneCases} of ${TOTAL} cases done.`
          : `Starting the benchmark: ${TOTAL} cases, about 200 model calls. On a laptop without a GPU that's roughly 6 to 10 hours. Leave it plugged in with the lid open.`,
      );
      const code = await run(process.execPath, [
        join(HERE, "run.mjs"),
        "--provider",
        "ollama",
        "--model",
        model,
        ...(existing ? ["--resume", existing] : []),
      ]);
      if (code === 0) continue; // loops once more to confirm all cases are done
      if (attempt >= 10) throw new Error("The benchmark stopped 10 times. Results so far are saved; run this command again later to continue.");
      say(`The run stopped (exit code ${code}). Waiting for Ollama to answer again, then continuing...`);
      if (!(await waitForOllama(30))) throw new Error("Ollama hasn't answered for 30 minutes. Start it again, then run this command to continue.");
    }

    // 3. The gate 1 spike on the same model
    const spikeRoot = join(REPO, "spike", "results");
    const spikeDone = newest(spikeRoot, "report.md", (d) => readFileSync(join(d, "report.md"), "utf8").includes(`with ${providerLabel}.`));
    if (!args.includes("--no-spike") && !spikeDone) {
      say("Running the gate 1 spike on the same model (30 calls, about an hour)...");
      await run("npm", ["run", "spike", "--", "--provider", "ollama", "--model", model]);
    }
  } finally {
    stopAwake();
  }

  // 4. The README
  say("Writing the numbers into README.md and demo/benchmark/RESULTS.md...");
  const bench = newest(join(HERE, "results"), "results.json", (d) => loadRun(d).provider === providerLabel);
  const spike = newest(join(REPO, "spike", "results"), "report.md", (d) =>
    readFileSync(join(d, "report.md"), "utf8").includes(`with ${providerLabel}.`),
  );
  const fillArgs = [join(HERE, "fill-readme.mjs"), bench, ...(spike ? ["--spike", spike] : [])];
  spawnSync(process.execPath, fillArgs, { cwd: REPO, stdio: "inherit" });
  const s = summarize(loadRun(bench));
  say(
    `Done. Belief Diff on ${model}: caught ${s.caught} of ${s.breaks} breaks, proved ${s.proven} with a probe test, ` +
      `${s.quietHarmless} of ${s.harmless} harmless changes raised no alarm.\n\n` +
      "README.md and demo/benchmark/RESULTS.md now have the numbers. To publish them, one per line:\n\n" +
      "  git checkout -b benchmark-results\n" +
      "  git add README.md demo/benchmark/RESULTS.md\n" +
      '  git commit -m "Benchmark results on a local model"\n' +
      "  git push -u origin benchmark-results\n",
  );
}

main().catch((err) => {
  console.error(`\novernight run stopped: ${err.message}`);
  process.exit(1);
});
