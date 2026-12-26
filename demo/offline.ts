// The README demo in one command, with no model to install and no API key.
//
//   npm run demo                      sets up ../canteen-demo, checks it, opens the dashboard
//   npm run demo -- --force           starts over
//   npm run demo -- --dir <folder>    puts the demo repo somewhere else
//   npm run demo -- --no-open         prints the dashboard's address instead of opening it
//
// What's real: the canteen app, git, every Belief Diff step, and the probe
// tests, which run with the app's own Vitest before and after the change.
// What's recorded: the model's answers, replayed from a real run of the local
// 7B model (packages/cli/test/recorded-model.ts). For a live model, see
// demo/README.md.

import { join, resolve } from "node:path";
import { BeliefStore, runCheck } from "@belief-diff/core";
import { main } from "../packages/cli/src/main.js";
import { smallModel } from "../packages/cli/test/recorded-model.js";
import { DEFAULT_DIR, DEMO, argValue, bd, run } from "./lib.mjs";

const args = process.argv.slice(2);
const dir = resolve(argValue(args, "--dir") ?? DEFAULT_DIR);

try {
  run(process.execPath, [join(DEMO, "setup.mjs"), "--dir", dir, "--provider", "ollama", ...(args.includes("--force") ? ["--force"] : [])], DEMO, { quiet: true });
  console.log(`The canteen app is in ${dir}, with seven beliefs pinned.\n`);
  run(process.execPath, [join(DEMO, "scenario.mjs"), "lunch", "--dir", dir], DEMO);

  console.log("\nChecking the beliefs (recorded model answers, real probe tests)...");
  const store = BeliefStore.open(dir);
  try {
    await runCheck(dir, store, { provider: smallModel("leads"), onProgress: (m: string) => console.log(m) });
  } finally {
    store.close();
  }
  await main(["card"], dir);

  console.log(`
To replay the fix, leave the dashboard running and, in another terminal, run:

  node "${join(DEMO, "scenario.mjs")}" fix-cache --dir "${dir}"

Then click "Re-run probe" on belief #1, and "Pin as test" once it passes.
`);
  bd(["dashboard", ...(args.includes("--no-open") ? ["--no-open"] : [])], dir);
} catch (err) {
  console.error(`\ndemo failed: ${(err as Error).message}`);
  process.exit(1);
}
