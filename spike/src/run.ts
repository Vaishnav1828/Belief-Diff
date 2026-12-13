/**
 * Gate 1 spike: can Opus 5.5 tell a broken belief from a harmless change?
 *
 *   npm run spike:check            validate fixtures, no API calls
 *   npm run spike                  judge 20 pairs + extract from 10 prompts
 *   npm run spike -- --only judge  just the judge (or --only extract)
 *   npm run spike -- --case b01    only cases whose id contains "b01"
 *
 * Model provider: Gemini when GEMINI_API_KEY is set, Claude otherwise.
 * Force one with --provider gemini|ollama|anthropic, pick a model with --model.
 *
 * Gate: at least 16 of 20 verdicts right (alarm vs no alarm).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  createProvider,
  extractBeliefs,
  judgeBelief,
  scoreVerdicts,
  type Extraction,
  type Provider,
  QuotaExhaustedError,
  isAlarm,
  type ScoredCase,
  type Verdict,
} from "@belief-diff/core";
import { brokenCases } from "../cases/broken.js";
import { holdsCases } from "../cases/holds.js";
import { extractionCases } from "../prompts/extraction.js";
import { buildJudgeInput, coversAll } from "./load.js";
import type { ExtractionCase, SpikeCase } from "./types.js";

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    only: { type: "string" },
    case: { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    rpm: { type: "string" },
    effort: { type: "string", default: "high" },
    // Default: 4 for hosted models, 1 for a local Ollama model (it runs one request at a time anyway).
    concurrency: { type: "string" },
  },
});

function makeProvider() {
  return createProvider({
    provider: args.provider as "gemini" | "ollama" | "anthropic" | undefined,
    model: args.model,
    rpm: args.rpm ? Number(args.rpm) : undefined,
  });
}

function concurrencyFor(provider: Provider): number {
  if (args.concurrency) return Number(args.concurrency);
  return provider.name === "ollama" ? 1 : 4;
}

const allCases: SpikeCase[] = [...brokenCases, ...holdsCases];
// --case takes one or more comma-separated id fragments: --case b10,h05,h06
const caseFilters = args.case?.split(",").map((f) => f.trim()).filter(Boolean);
const pick = (id: string) => !caseFilters || caseFilters.some((f) => id.includes(f));
const cases = allCases.filter((c) => pick(c.id));
const prompts = extractionCases.filter((p) => pick(p.id));

/** Set once a provider reports its quota is used up, so no more requests go out. */
let quotaStop: string | undefined;

function noteQuota(err: unknown) {
  if (err instanceof QuotaExhaustedError && !quotaStop) {
    quotaStop = err.message;
    console.log(`  STOP  ${err.message}. Skipping the remaining calls.`);
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function dryRun(): number {
  let problems = 0;
  for (const c of allCases) {
    try {
      const input = buildJudgeInput(c);
      const files = input.changes.map((ch) => ch.path).join(", ");
      console.log(`ok   ${c.id.padEnd(34)} ${c.expected.padEnd(7)} ${files}`);
    } catch (err) {
      problems++;
      console.log(`FAIL ${c.id}: ${(err as Error).message}`);
    }
  }
  const ids = new Set(allCases.map((c) => c.id));
  if (ids.size !== allCases.length) {
    problems++;
    console.log("FAIL duplicate case ids");
  }
  const broken = allCases.filter((c) => c.expected !== "holds").length;
  console.log(`\n${allCases.length} belief/diff pairs: ${broken} break a belief, ${allCases.length - broken} keep it.`);
  console.log(`${extractionCases.length} extraction prompts.`);
  console.log(problems === 0 ? "Fixtures are valid." : `${problems} fixture problem(s).`);
  return problems === 0 ? 0 : 1;
}

interface JudgeResult {
  id: string;
  belief: string;
  expected: SpikeCase["expected"];
  why: string;
  verdict?: Verdict;
  error?: string;
  ms: number;
}

async function runJudge(provider: Provider): Promise<{ results: JudgeResult[]; passed: boolean; summary: string }> {
  console.log(`Judging ${cases.length} pairs with ${provider.name}/${provider.modelFor("judge")}...`);
  const results = await mapLimit(cases, concurrencyFor(provider), async (c): Promise<JudgeResult> => {
    const started = Date.now();
    const base = { id: c.id, belief: c.belief.text, expected: c.expected, why: c.why };
    if (quotaStop) return { ...base, error: `skipped: ${quotaStop}`, ms: 0 };
    try {
      const verdict = await judgeBelief(buildJudgeInput(c), {
        provider,
        effort: args.effort as "low" | "medium" | "high" | "xhigh" | "max",
      });
      const mark = isAlarm(verdict.verdict) === isAlarm(c.expected) ? "right" : "WRONG";
      console.log(`  ${mark.padEnd(5)} ${c.id.padEnd(34)} expected ${c.expected.padEnd(7)} got ${verdict.verdict}`);
      return { ...base, verdict, ms: Date.now() - started };
    } catch (err) {
      noteQuota(err);
      console.log(`  ERROR ${c.id}: ${(err as Error).message}`);
      return { ...base, error: (err as Error).message, ms: Date.now() - started };
    }
  });
  const scored: ScoredCase[] = results.map((r) => ({
    id: r.id,
    expected: r.expected,
    got: r.verdict?.verdict ?? "error",
  }));
  const score = scoreVerdicts(scored);
  const summary = [
    `Judge: ${score.correct}/${score.total} right (${score.exact}/${score.total} exact status).`,
    `False alarms: ${score.falseAlarms.length ? score.falseAlarms.join(", ") : "none"}.`,
    `Misses: ${score.misses.length ? score.misses.join(", ") : "none"}.`,
    `No verdict (error or skipped): ${score.errors.length ? score.errors.join(", ") : "none"}.`,
    `Gate (16 of 20): ${score.passedGate ? "PASSED" : "NOT PASSED"}.`,
  ].join("\n");
  return { results, passed: score.passedGate, summary };
}

interface ExtractResult {
  id: string;
  prompt: string;
  extraction?: Extraction;
  error?: string;
  pass: boolean;
  notes: string[];
}

function checkExtraction(p: ExtractionCase, ex: Extraction): { pass: boolean; notes: string[] } {
  const notes: string[] = [];
  const n = ex.beliefs.length;
  if (n < p.min || n > p.max) notes.push(`got ${n} beliefs, expected ${p.min}-${p.max}`);
  for (const keywords of p.mustCover) {
    if (!ex.beliefs.some((b) => coversAll(b.text, keywords))) notes.push(`no belief mentions ${keywords.join(" + ")}`);
  }
  return { pass: notes.length === 0, notes };
}

async function runExtract(provider: Provider): Promise<{ results: ExtractResult[]; summary: string }> {
  console.log(`\nExtracting beliefs from ${prompts.length} prompts with ${provider.name}/${provider.modelFor("extractor")}...`);
  const results = await mapLimit(prompts, concurrencyFor(provider), async (p): Promise<ExtractResult> => {
    if (quotaStop) return { id: p.id, prompt: p.prompt, error: `skipped: ${quotaStop}`, pass: false, notes: [] };
    try {
      const extraction = await extractBeliefs(p.prompt, { provider });
      const { pass, notes } = checkExtraction(p, extraction);
      console.log(`  ${pass ? "ok  " : "MISS"} ${p.id.padEnd(22)} ${extraction.beliefs.map((b) => b.text).join(" | ") || "(none)"}`);
      return { id: p.id, prompt: p.prompt, extraction, pass, notes };
    } catch (err) {
      noteQuota(err);
      console.log(`  ERROR ${p.id}: ${(err as Error).message}`);
      return { id: p.id, prompt: p.prompt, error: (err as Error).message, pass: false, notes: [] };
    }
  });
  const passed = results.filter((r) => r.pass).length;
  return { results, summary: `Extraction: ${passed}/${results.length} prompts gave the expected beliefs.` };
}

function report(providerLabel: string, judge?: Awaited<ReturnType<typeof runJudge>>, extract?: Awaited<ReturnType<typeof runExtract>>): string {
  const lines: string[] = [`# Spike results`, ``, `Run at ${new Date().toISOString()} with ${providerLabel}.`, ``];
  if (judge) {
    lines.push(`## Judge`, ``, "```", judge.summary, "```", ``);
    lines.push(`| Case | Belief | Expected | Got | Confidence | Reason |`, `|---|---|---|---|---|---|`);
    for (const r of judge.results) {
      const got = r.verdict?.verdict ?? `error: ${r.error}`;
      const reason = (r.verdict?.reason ?? "").replace(/\|/g, "\\|");
      lines.push(`| ${r.id} | ${r.belief} | ${r.expected} | ${got} | ${r.verdict?.confidence ?? ""} | ${reason} |`);
    }
    lines.push(``);
  }
  if (extract) {
    lines.push(`## Extraction`, ``, extract.summary, ``);
    for (const r of extract.results) {
      lines.push(`### ${r.id} ${r.pass ? "(ok)" : "(miss)"}`, ``, `> ${r.prompt}`, ``);
      for (const b of r.extraction?.beliefs ?? []) lines.push(`- **${b.kind}**: ${b.text}`);
      for (const rej of r.extraction?.rejected ?? []) lines.push(`- _dropped (${rej.failed_test})_: ${rej.claim}`);
      for (const note of r.notes) lines.push(`- note: ${note}`);
      if (r.error) lines.push(`- error: ${r.error}`);
      lines.push(``);
    }
  }
  return lines.join("\n");
}

async function main(): Promise<number> {
  if (args["dry-run"]) return dryRun();
  if (dryRun() !== 0) return 1;
  console.log("");
  const provider = makeProvider();
  if (provider.warmUp) {
    console.log(`Loading ${provider.modelFor("judge")} (the first load can take a minute)...`);
    try {
      await provider.warmUp("judge");
    } catch (err) {
      console.log(`\n${(err as Error).message}\n`);
      return 1;
    }
  }
  const judge = args.only === "extract" ? undefined : await runJudge(provider);
  const extract = args.only === "judge" ? undefined : await runExtract(provider);

  const errors = [...(judge?.results ?? []), ...(extract?.results ?? [])].map((r) => r.error ?? "");
  if (errors.length > 0 && errors.every((e) => /authentication|api key|apikey|api_key|permission_denied|unauthenticated/i.test(e))) {
    console.log("\nEvery call failed to authenticate. Set GEMINI_API_KEY (or run `ant auth login` / set ANTHROPIC_API_KEY for Claude), then try again.\n");
    return 1;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = fileURLToPath(new URL(`../results/${stamp}/`, import.meta.url));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "results.json"), JSON.stringify({ judge, extract }, null, 2));
  writeFileSync(join(outDir, "report.md"), report(`${provider.name}/${provider.modelFor("judge")}`, judge, extract));

  console.log("");
  if (judge) console.log(judge.summary);
  if (extract) console.log(extract.summary);
  console.log(`\nFull report: ${join(outDir, "report.md")}`);
  return 0;
}

process.exitCode = await main();
