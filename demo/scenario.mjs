// Replay a recorded agent change on the demo repo, so the story is the same
// on every take. Run it from inside the demo repo, or pass --dir.
//
//   node demo/scenario.mjs lunch        the three agent tasks from the demo (adds the cache leak)
//   node demo/scenario.mjs fix-cache    the fix: key the orders cache by student

import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_DIR, DEMO, argValue } from "./lib.mjs";

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--") && a !== argValue(args, "--dir"));
const dir = resolve(argValue(args, "--dir") ?? (existsSync(join(process.cwd(), ".belief-diff")) ? process.cwd() : DEFAULT_DIR));
const scenarioDir = name ? join(DEMO, "scenarios", name) : "";

if (!name || !existsSync(join(scenarioDir, "scenario.json"))) {
  console.error("Usage: node demo/scenario.mjs <lunch|fix-cache> [--dir path/to/canteen-demo]");
  process.exit(1);
}
if (!existsSync(join(dir, "src", "app.js"))) {
  console.error(`${dir} isn't the canteen demo repo. Run: node demo/setup.mjs`);
  process.exit(1);
}

const scenario = JSON.parse(readFileSync(join(scenarioDir, "scenario.json"), "utf8"));
cpSync(join(scenarioDir, "files"), dir, { recursive: true });
for (const file of scenario.delete) rmSync(join(dir, file), { force: true });
console.log(`${scenario.title}\n`);
for (const p of scenario.prompts) console.log(`  agent was asked: "${p}"`);
console.log(`\nApplied to ${dir}.`);
