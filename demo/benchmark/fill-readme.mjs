// Puts real-model numbers into the README and saves the full report as
// demo/benchmark/RESULTS.md (a file that is committed, unlike results/).
//
//   node demo/benchmark/fill-readme.mjs                 newest benchmark and spike runs
//   node demo/benchmark/fill-readme.mjs <results dir>   a given benchmark run
//   node demo/benchmark/fill-readme.mjs --spike <dir>   a given spike run
//
// The README parts it rewrites sit between <!-- bench:start --> / <!-- bench:end -->
// and <!-- gate1:start --> / <!-- gate1:end -->.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { modelLabel, renderReport, summarize } from "./report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const README = join(REPO, "README.md");
const TOTAL_CASES = readdirSync(join(HERE, "cases")).length;
const BELIEFS = JSON.parse(readFileSync(join(HERE, "beliefs.json"), "utf8"));

/** The newest folder under `root` that has the given file. */
export function newest(root, file, accept = () => true) {
  if (!existsSync(root)) return undefined;
  return readdirSync(root)
    .sort()
    .reverse()
    .map((d) => join(root, d))
    .find((d) => existsSync(join(d, file)) && accept(d));
}

function replaceBlock(text, name, body) {
  const re = new RegExp(`(<!-- ${name}:start -->\\n)[\\s\\S]*?(\\n<!-- ${name}:end -->)`);
  if (!re.test(text)) throw new Error(`README.md has no <!-- ${name}:start --> ... <!-- ${name}:end --> block`);
  return text.replace(re, `$1${body}$2`);
}

export function benchBlock(done) {
  const s = summarize(done);
  const label = modelLabel(s.provider);
  const partial = s.cases < TOTAL_CASES;
  // The app's own tests catch only b09, the sold-out check (see run.mjs --check).
  const ranBreaks = done.cases.filter((r) => r.kind === "break").map((r) => r.id);
  const ownCaught = ranBreaks.filter((id) => id === "b09").length;
  const lines = [
    `| | App's own tests | Belief Diff, ${label} |`,
    `|---|---|---|`,
    `| Breaks caught | ${ownCaught} of ${s.breaks} | **${s.caught} of ${s.breaks}** |`,
    `| Breaks proven by a probe test | n/a | **${s.proven} of ${s.breaks}** |`,
    `| Harmless changes with no alarm | ${s.harmless} of ${s.harmless} | ${s.quietHarmless} of ${s.harmless} |`,
    `| False alarms on another belief | n/a | ${s.falseTotal}, in ${s.falseCases} of ${s.cases} changes |`,
    `| PROVEN labels on a belief that still held | n/a | ${s.wrongProofs} |`,
    "",
    `${partial ? `Run on ${s.cases} of the ${TOTAL_CASES} cases so far. ` : ""}${s.calls} model calls in ${Math.round((s.seconds / 3600) * 10) / 10} hours` +
      `${s.provider.startsWith("ollama/") ? " on a CPU, with no GPU and no API key" : ""}. ` +
      `Every case and verdict is in [demo/benchmark/RESULTS.md](demo/benchmark/RESULTS.md).`,
  ];
  return lines.join("\n");
}

/** Spike results.json doesn't name its model; its report.md does ("... with ollama/qwen2.5-coder:7b."). */
function spikeProvider(dir) {
  const report = readFileSync(join(dir, "report.md"), "utf8");
  return /with ([a-z]+\/[^\s]+?)\.\s*$/m.exec(report)?.[1];
}

export function gate1Block(spikeDir) {
  const rows = [
    "| Model | Judge (20 pairs) | False alarms on harmless twins | Extractor (10 prompts) |",
    "|---|---|---|---|",
    "| Gemini 4 Hydrogen | **20 / 20** | **0 / 10** | |",
    "| Gemini 3.8 Flash | | | 9 / 10 |",
  ];
  if (spikeDir) {
    const { judge, extract } = JSON.parse(readFileSync(join(spikeDir, "results.json"), "utf8"));
    const label = modelLabel(spikeProvider(spikeDir) ?? "ollama/qwen2.5-coder:7b");
    const alarm = (v) => v === "broken" || v === "weakened";
    const judged = judge?.results ?? [];
    const right = judged.filter((r) => r.verdict && alarm(r.verdict.verdict) === alarm(r.expected)).length;
    const twins = judged.filter((r) => r.expected === "holds");
    const falseAlarms = twins.filter((r) => r.verdict && alarm(r.verdict.verdict)).length;
    const ex = extract?.results ?? [];
    const exOk = ex.filter((r) => r.pass).length;
    rows.push(
      `| ${label} | ${judged.length ? `${right} / ${judged.length}` : ""} | ${twins.length ? `${falseAlarms} / ${twins.length}` : ""} | ${ex.length ? `${exOk} / ${ex.length}` : ""} |`,
    );
  }
  return rows.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const spikeArg = args.indexOf("--spike");
  const spikeDir = spikeArg >= 0 ? resolve(args[spikeArg + 1]) : newest(join(REPO, "spike", "results"), "results.json", (d) => existsSync(join(d, "report.md")));
  const benchArg = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--spike");
  const benchDir = benchArg ? resolve(benchArg) : newest(join(HERE, "results"), "results.json");

  let readme = readFileSync(README, "utf8");
  const eol = readme.includes("\r\n") ? "\r\n" : "\n";
  readme = readme.replace(/\r\n/g, "\n");

  if (benchDir) {
    const done = JSON.parse(readFileSync(join(benchDir, "results.json"), "utf8"));
    readme = replaceBlock(readme, "bench", benchBlock(done));
    writeFileSync(join(HERE, "RESULTS.md"), renderReport(done, BELIEFS, TOTAL_CASES).replace(/\n/g, eol));
    const s = summarize(done);
    console.log(`Benchmark (${s.provider}, ${s.cases} cases): caught ${s.caught}/${s.breaks}, proven ${s.proven}/${s.breaks}, quiet harmless ${s.quietHarmless}/${s.harmless}.`);
  } else {
    console.log("No benchmark results found under demo/benchmark/results.");
  }
  if (spikeDir) {
    readme = replaceBlock(readme, "gate1", gate1Block(spikeDir));
    console.log(`Gate 1 row added from ${spikeDir}.`);
  }
  writeFileSync(README, readme.replace(/\n/g, eol));
  console.log("README.md updated.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
