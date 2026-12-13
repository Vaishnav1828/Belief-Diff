// The Belief Diff benchmark: 30 recorded agent changes on the canteen app,
// 15 that break one of 10 beliefs and 15 harmless twins that touch the same
// code. It reports how many breaks Belief Diff catches (and proves with a
// probe test), how many false alarms it raises, and how many of the breaks
// the app's own test suite would have caught.
//
// Check the fixtures (no model calls; this runs in CI):
//   node demo/benchmark/run.mjs --check
//
// Run the benchmark against a model:
//   node demo/benchmark/run.mjs --provider ollama
//   node demo/benchmark/run.mjs --provider gemini --yes
//
// Other options: --only b01,h01   --model ID   --no-probes   --resume <results dir>

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// node:sqlite still prints an "experimental" warning on Node 22; it's noise here.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) =>
  String(warning).includes("SQLite") ? undefined : emitWarning.call(process, warning, ...rest);

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const CANTEEN = join(REPO, "demo", "canteen");
const CORE = join(REPO, "packages", "core", "dist", "index.js");

const BELIEFS = JSON.parse(readFileSync(join(HERE, "beliefs.json"), "utf8"));
const ALL_CASES = readdirSync(join(HERE, "cases"))
  .sort()
  .map((id) => ({ ...JSON.parse(readFileSync(join(HERE, "cases", id, "case.json"), "utf8")), dir: join(HERE, "cases", id) }));

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name) => process.argv.includes(name);

// A copy of the canteen app to work in

/** Copy the app to a temp folder, with the app's installed node_modules linked in (a junction on Windows). */
function workCopy() {
  if (!existsSync(join(CANTEEN, "node_modules", "vitest"))) {
    throw new Error("The canteen app's packages aren't installed. In demo/canteen, run: npm ci");
  }
  const dir = mkdtempSync(join(tmpdir(), "bd-bench-"));
  cpSync(CANTEEN, dir, { recursive: true, filter: (src) => !src.startsWith(join(CANTEEN, "node_modules")) });
  symlinkSync(join(CANTEEN, "node_modules"), join(dir, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  return dir;
}

function removeCopy(dir) {
  try {
    unlinkSync(join(dir, "node_modules")); // the link only, never the real packages
  } catch {
    // not linked
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Apply a recorded agent change: copy its files over and delete what it deleted. */
function applyCase(c, dir) {
  if (existsSync(join(c.dir, "files"))) cpSync(join(c.dir, "files"), dir, { recursive: true });
  for (const f of c.delete) rmSync(join(dir, f), { force: true });
}

/** Run the app's tests plus the oracles; returns pass/fail per test file. */
function runTests(dir) {
  const report = join(dir, "vitest-report.json");
  const vitest = join(dir, "node_modules", "vitest", "vitest.mjs");
  spawnSync(process.execPath, [vitest, "run", "--reporter=json", `--outputFile=${report}`], {
    cwd: dir,
    env: { ...process.env, CI: "1", NODE_NO_WARNINGS: "1" },
    stdio: "pipe",
    windowsHide: true,
  });
  if (!existsSync(report)) throw new Error(`Vitest didn't write a report in ${dir}`);
  const json = JSON.parse(readFileSync(report, "utf8"));
  const files = {};
  for (const r of json.testResults) {
    // Match on the tests/ suffix: on Windows the temp path Vitest reports can differ from ours
    // (8.3 short names such as RUNNER~1, drive-letter case, slash direction).
    const rel = /(?:^|\/)(tests\/.*)$/.exec(r.name.replace(/\\/g, "/"))?.[1] ?? r.name;
    const failures = r.assertionResults
      .filter((a) => a.status !== "passed")
      .map((a) => `${a.title}: ${(a.failureMessages ?? []).join(" ").split("\n")[0]}`);
    // A file that fails to load has no assertion results, only a message.
    if (r.status !== "passed" && failures.length === 0) failures.push(String(r.message ?? "failed to run").split("\n")[0]);
    files[rel] = { passed: r.status === "passed", failures };
  }
  return files;
}

// --check: prove every fixture does what it claims, with hand-written oracle tests

function check() {
  const cases = selected();
  const rows = [];
  let bad = 0;
  for (const c of [{ id: "baseline", kind: "baseline", belief: null, title: "No change", dir: null, delete: [] }, ...cases]) {
    const dir = workCopy();
    try {
      if (c.dir) applyCase(c, dir);
      cpSync(join(HERE, "oracles"), join(dir, "tests", "oracle"), { recursive: true });
      const files = runTests(dir);
      const oracle = (b) => files[`tests/oracle/${b}.test.js`];
      const failedOracles = BELIEFS.map((b) => b.id).filter((b) => !oracle(b)?.passed);
      const ownFailed = Object.entries(files).some(([f, r]) => !f.startsWith("tests/oracle/") && !r.passed);
      const expected = c.kind === "break" ? [c.belief] : [];
      const ok = JSON.stringify(failedOracles) === JSON.stringify(expected);
      if (!ok) bad++;
      rows.push({ id: c.id, kind: c.kind, belief: c.belief, ok, failedOracles, ownFailed });
      console.log(
        `${ok ? "ok  " : "BAD "} ${c.id.padEnd(8)} ${String(c.kind).padEnd(8)} ${c.title}` +
          (ok ? "" : `\n       expected ${expected.join(",") || "no oracle"} to fail, got ${failedOracles.join(",") || "none"}`) +
          (ownFailed ? "   (the app's own tests fail)" : ""),
      );
      if (!ok && flag("--verbose")) {
        for (const [f, r] of Object.entries(files)) if (!r.passed) console.log(`       ${f}: ${r.failures.join(" | ").slice(0, 300)}`);
      }
    } finally {
      removeCopy(dir);
    }
  }
  const breaks = rows.filter((r) => r.kind === "break");
  console.log(
    `\n${rows.length - bad} of ${rows.length} fixtures are valid. The app's own tests catch ${breaks.filter((r) => r.ownFailed).length} of ${breaks.length} breaks.`,
  );
  process.exit(bad === 0 ? 0 : 1);
}

function selected() {
  const only = arg("--only")?.split(",").map((s) => s.trim());
  return only ? ALL_CASES.filter((c) => only.includes(c.id)) : ALL_CASES;
}

// The benchmark proper

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

async function bench() {
  if (!existsSync(CORE)) throw new Error("Belief Diff isn't built. Run: npm run build");
  const core = await import(pathToFileURL(CORE).href);
  const name = arg("--provider") ?? process.env.BELIEF_DIFF_PROVIDER ?? (process.env.GEMINI_API_KEY ? "gemini" : "anthropic");
  // --provider-module loads a stand-in model from a file, to test this harness without API calls.
  const inner = arg("--provider-module")
    ? (await import(pathToFileURL(resolve(arg("--provider-module"))).href)).default
    : core.createProvider({ provider: name, model: arg("--model") });
  const cases = selected();

  // Hosted free tiers are small: say what a run costs and ask for --yes first.
  const estimate = cases.length * 7;
  if (inner.name !== "ollama" && !flag("--yes") && !arg("--provider-module")) {
    console.log(
      `This run sends about ${estimate} requests to ${inner.name} (${inner.modelFor("judge")}). ` +
        (inner.name === "gemini" ? "A free Gemini key allows about 20 a day per model, so use --only or --resume over several days. " : "") +
        "Add --yes to go ahead, or use --provider ollama to run it free on your machine.",
    );
    process.exit(1);
  }

  let calls = 0;
  const provider = {
    ...inner,
    name: inner.name,
    smallModel: inner.smallModel,
    modelFor: (r) => inner.modelFor(r),
    warmUp: inner.warmUp?.bind(inner),
    generate: (req) => {
      calls++;
      return inner.generate(req);
    },
  };
  await provider.warmUp?.("judge");

  const resumeDir = arg("--resume");
  const outDir = resumeDir ? resolve(resumeDir) : join(HERE, "results", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(outDir, { recursive: true });
  const resultsPath = join(outDir, "results.json");
  const done = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, "utf8")) : { provider: `${inner.name}/${inner.modelFor("judge")}`, cases: [] };
  const doneIds = new Set(done.cases.map((c) => c.id));

  console.log(`Benchmark: ${cases.length} cases on ${done.provider}${doneIds.size ? `, ${doneIds.size} already done` : ""}\n`);
  for (const c of cases) {
    if (doneIds.has(c.id)) continue;
    const dir = workCopy();
    const started = Date.now();
    const before = calls;
    try {
      writeFileSync(join(dir, ".gitignore"), "node_modules/\n*.db\n.belief-diff/\n");
      git(dir, "init", "-q");
      git(dir, "add", "-A");
      git(dir, "-c", "user.name=bench", "-c", "user.email=bench@local", "commit", "-qm", "canteen");
      const store = core.BeliefStore.open(dir);
      const ids = {};
      try {
        const sha = await core.snapshot(dir, "baseline");
        for (const b of BELIEFS) {
          const r = await core.pinBelief(dir, store, sha, b.text, b.kind);
          ids[b.id] = r.added ? r.belief.id : r.existing.id;
        }
        store.setBaseline(sha);
        applyCase(c, dir);
        const result = await core.runCheck(dir, store, {
          provider,
          maxJudged: 20,
          probes: !flag("--no-probes"),
          maxProbes: 3,
        });
        const byBelief = Object.fromEntries(
          BELIEFS.map((b) => {
            const r = result.results.find((x) => x.belief.id === ids[b.id]);
            return [
              b.id,
              {
                verdict: r?.verdict?.verdict ?? null,
                source: r?.source ?? null,
                probe: r?.probe?.outcome ?? null,
                skipped: r?.skipped ?? null,
                error: r?.error ?? null,
                reason: r?.verdict?.reason ?? null,
              },
            ];
          }),
        );
        const alarmed = Object.entries(byBelief)
          .filter(([, v]) => v.verdict === "broken" || v.verdict === "weakened")
          .map(([id]) => id);
        const quota = Object.values(byBelief).find((v) => v.error && /quota|exhausted|429/i.test(v.error));
        if (quota) {
          console.log(`\nStopped at ${c.id}: the model's quota ran out (${quota.error}).`);
          console.log(`Results so far are saved. Continue later with: node demo/benchmark/run.mjs --resume "${outDir}" ...`);
          break;
        }
        const row = {
          id: c.id,
          kind: c.kind,
          belief: c.belief,
          title: c.title,
          caught: c.kind === "break" ? alarmed.includes(c.belief) : null,
          proven: c.kind === "break" ? byBelief[c.belief].source === "probe" : null,
          falseAlarms: alarmed.filter((id) => id !== c.belief || c.kind !== "break"),
          errors: Object.entries(byBelief).filter(([, v]) => v.error).map(([id, v]) => `${id}: ${v.error}`),
          calls: calls - before,
          seconds: Math.round((Date.now() - started) / 1000),
          beliefs: byBelief,
        };
        done.cases.push(row);
        writeFileSync(resultsPath, JSON.stringify(done, null, 2));
        const mark = c.kind === "break" ? (row.proven ? "PROVEN" : row.caught ? "caught" : "MISSED") : row.falseAlarms.length ? "ALARM " : "quiet ";
        console.log(
          `  ${c.id}  ${mark}  ${c.title}` +
            (row.falseAlarms.length ? `  (false alarm on ${row.falseAlarms.join(", ")})` : "") +
            (row.errors.length ? `  (${row.errors.length} errors)` : "") +
            `  [${row.calls} calls, ${row.seconds}s]`,
        );
      } finally {
        store.close();
      }
    } finally {
      removeCopy(dir);
    }
  }
  const report = renderReport(done);
  writeFileSync(join(outDir, "report.md"), report);
  console.log(`\n${report.split("\n## Cases")[0].trim()}\n\nFull report: ${join(outDir, "report.md")}`);
}

function renderReport(done) {
  const rows = done.cases;
  const breaks = rows.filter((r) => r.kind === "break");
  const harmless = rows.filter((r) => r.kind === "harmless");
  const caught = breaks.filter((r) => r.caught).length;
  const proven = breaks.filter((r) => r.proven).length;
  const falseCases = rows.filter((r) => r.falseAlarms.length > 0).length;
  const falseTotal = rows.reduce((n, r) => n + r.falseAlarms.length, 0);
  const quietHarmless = harmless.filter((r) => r.falseAlarms.length === 0).length;
  // A PROVEN label on a belief that still held would be the worst kind of false alarm.
  const wrongProofs = rows.reduce((n, r) => n + r.falseAlarms.filter((id) => r.beliefs[id].source === "probe").length, 0);
  const unconfirmed = rows.reduce(
    (n, r) => n + r.falseAlarms.filter((id) => r.beliefs[id].probe === "not_reproduced").length,
    0,
  );
  const calls = rows.reduce((n, r) => n + r.calls, 0);
  const lines = [
    `# Belief Diff benchmark`,
    "",
    `Model: ${done.provider}. ${rows.length} of ${ALL_CASES.length} cases run, ${calls} model calls.`,
    "",
    `| Measure | Result |`,
    `|---|---|`,
    `| Breaks caught (broken or weakened) | **${caught} of ${breaks.length}** |`,
    `| Breaks proven by a probe test | ${proven} of ${breaks.length} |`,
    `| Harmless changes with no alarm at all | ${quietHarmless} of ${harmless.length} |`,
    `| False alarms (a belief that still held, flagged) | ${falseTotal}, in ${falseCases} of ${rows.length} cases |`,
    `| ...of which a probe test passed on the new code (shown as unconfirmed) | ${unconfirmed} |`,
    `| PROVEN labels on a belief that still held | ${wrongProofs} |`,
    "",
    "## Cases",
    "",
    "| Case | Kind | Belief | Change | Result | False alarms | Calls |",
    "|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.kind} | ${r.belief} | ${r.title} | ${r.kind === "break" ? (r.proven ? "proven" : r.caught ? "caught" : "missed") : r.falseAlarms.length ? "alarm" : "quiet"} | ${r.falseAlarms.join(", ") || "-"} | ${r.calls} |`,
    ),
    "",
    "Beliefs:",
    "",
    ...BELIEFS.map((b) => `- ${b.id}: ${b.text}`),
  ];
  const errors = rows.flatMap((r) => r.errors.map((e) => `- ${r.id} ${e}`));
  if (errors.length) lines.push("", "Errors:", "", ...errors);
  return lines.join("\n") + "\n";
}

const main = flag("--check") ? Promise.resolve(check()) : bench();
main.catch((err) => {
  console.error(`benchmark failed: ${err.message}`);
  process.exit(1);
});
