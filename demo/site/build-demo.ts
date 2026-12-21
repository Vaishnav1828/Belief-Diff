// Build the data for the website's public demo (GitHub Pages): the canteen
// lunch demo from the README, played start to finish in a fresh repo, then
// exported with `bd export --data-only`.
//
//   npm run build
//   npx tsx demo/site/build-demo.ts       writes demo/site/data/
//   npx tsx demo/site/build-demo.ts --keep ../canteen-site
//                                         also keeps the demo repo there, so
//                                         `bd dashboard` can run on it live
//
// What's real: the canteen app, git, every Belief Diff step (pins, prompt
// capture, the check with its static checks, lead scan and probe tests, the
// probe re-run after the fix, pinning the probe as a test, accepting a
// belief). The probe tests run with the app's own Vitest, before and after.
// What's recorded: the model's answers, replayed from the local 7B model's
// real run (packages/cli/test/recorded-model.ts), so the demo needs no model
// and no key. The story is staged over one day so the timeline reads like
// a real one; the steps run in seconds.

import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BeliefStore, runCheck } from "@belief-diff/core";
import { exportSite } from "../../packages/cli/src/export.js";
import { onPrompt } from "../../packages/cli/src/hooks.js";
import { main } from "../../packages/cli/src/main.js";
import { BELIEFS, smallModel } from "../../packages/cli/test/recorded-model.js";

const DEMO = fileURLToPath(new URL("../", import.meta.url));
const OUT = fileURLToPath(new URL("./", import.meta.url));
const CANTEEN = join(DEMO, "canteen");

// A clock we can move, so the stored times tell the story's day.
const RealDate = Date;
let offset = 0;
class StoryDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + offset);
    else super(...(args as [string]));
  }
  static override now() {
    return RealDate.now() + offset;
  }
}
globalThis.Date = StoryDate as DateConstructor;
const at = (time: string) => {
  offset = RealDate.parse(`2026-12-15T${time}:00+05:30`) - RealDate.now();
};

const keepAt = process.argv.includes("--keep") ? process.argv[process.argv.indexOf("--keep") + 1] : undefined;
const parent = keepAt ? resolve(keepAt) : mkdtempSync(join(tmpdir(), "bd-site-"));
if (keepAt && existsSync(join(parent, "campus-canteen"))) throw new Error(`${join(parent, "campus-canteen")} already exists.`);
mkdirSync(parent, { recursive: true });
const repo = join(parent, "campus-canteen");
cpSync(CANTEEN, repo, { recursive: true, filter: (src) => !src.startsWith(join(CANTEEN, "node_modules")) });
symlinkSync(join(CANTEEN, "node_modules"), join(repo, "node_modules"), process.platform === "win32" ? "junction" : "dir");
// Keep the link out of the demo's commits.
execFileSync("git", ["init", "-q"], { cwd: repo });
appendFileSync(join(repo, ".git", "info", "exclude"), "node_modules\n");

function commit(message: string, author = "Asha Rao", email = "asha@canteen.dev") {
  const when = new Date().toISOString();
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", `user.name=${author}`, "-c", `user.email=${email}`, "commit", "-qm", message], {
    cwd: repo,
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  });
}

function apply(name: string) {
  const dir = join(DEMO, "scenarios", name);
  const scenario = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8")) as { delete: string[]; prompts: string[] };
  cpSync(join(dir, "files"), repo, { recursive: true });
  for (const f of scenario.delete) rmSync(join(repo, f), { force: true });
  return scenario.prompts;
}

async function prompt(text: string) {
  await onPrompt({ root: repo, input: { prompt: text, session_id: "demo" } as never });
  const store = BeliefStore.open(repo);
  try {
    for (const p of store.pendingPrompts()) store.claimPrompt(p.id);
  } finally {
    store.close();
  }
}

const quiet = process.stdout.write.bind(process.stdout);
const step = (s: string) => quiet(`  ${s}\n`);
process.stdout.write = (() => true) as typeof process.stdout.write;

try {
  at("09:05");
  commit("Campus canteen app: menu, orders, admin");
  at("09:12");
  await main(["init", "--no-hooks", "--provider", "ollama"], repo);
  step("init");
  for (const [i, [text, kind]] of BELIEFS.entries()) {
    at(`09:${String(14 + i).padStart(2, "0")}`);
    await main(["pin", text, ...(kind ? ["--kind", kind] : [])], repo);
  }
  step(`pinned ${BELIEFS.length} beliefs`);

  // Lunch: three agent tasks.
  const prompts = apply("lunch");
  for (const [i, p] of prompts.entries()) {
    at(`12:${String(31 + i * 6).padStart(2, "0")}`);
    await prompt(p);
  }
  at("12:58");
  commit("Cache the orders list, exam-week limit from env, move pricing to services", "Claude Code", "agent@canteen.dev");
  step("lunch change committed");

  at("13:04");
  const store = BeliefStore.open(repo);
  try {
    await runCheck(repo, store, { provider: smallModel("leads") });
  } finally {
    store.close();
  }
  step("checked");

  // The fix: Claude Code keys the cache by student.
  at("14:10");
  await prompt("Read .belief-diff/fix-1.md and do what it says.");
  apply("fix-cache");
  at("14:16");
  commit("Key the orders cache by student", "Claude Code", "agent@canteen.dev");
  at("14:18");
  await main(["probe", "1"], repo);
  step("re-probed #1");
  at("14:21");
  await main(["pin", "1"], repo);
  at("14:23");
  commit("Pin belief #1 as a test: students only see their own orders");
  step("pinned #1 as a test");

  // Pricing moved on purpose: accept the old belief, pin the new one.
  at("14:30");
  await main(["accept", "4"], repo);
  at("14:31");
  await main(["pin", "Order total calculation lives in src/services/pricing.js"], repo);
  step("accepted #4, pinned its replacement");

  at("14:40");
  const { dir } = await exportSite(repo, { out: OUT, dataOnly: true });
  process.stdout.write = quiet;
  console.log(`Wrote the demo data to ${dir}`);
} catch (err) {
  process.stdout.write = quiet;
  console.error(err);
  process.exitCode = 1;
} finally {
  if (keepAt) {
    console.log(`The demo repo is in ${repo}. Its node_modules links to demo/canteen's.`);
  } else {
    try {
      unlinkSync(join(repo, "node_modules"));
    } catch {
      // not linked
    }
    rmSync(parent, { recursive: true, force: true });
  }
}
