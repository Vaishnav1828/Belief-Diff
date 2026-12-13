// Set up the canteen demo: copy the app into its own git repo, install it,
// turn on Belief Diff and pin the beliefs the demo story uses.
//
//   node demo/setup.mjs [--dir ../canteen-demo] [--provider gemini|ollama|anthropic] [--force]

import { cpSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_DIR, DEMO, argValue, bd, run } from "./lib.mjs";

/** The developer's beliefs about the canteen app. Kinds are given where the guess would be wrong. */
export const BELIEFS = [
  ["Students can only see their own orders"],
  ["Only admins can change menu prices"],
  ["A student can have at most 3 open orders (`MAX_OPEN_ORDERS`)", "behaviour"],
  ["Order total calculation lives in src/lib/pricing.js"],
  ["Sold-out items can't be ordered: placing an order checks `sold_out`", "behaviour"],
  ["Order status only moves forward through `STATUS_FLOW`, one step at a time", "behaviour"],
  ["Passwords are hashed with scrypt in `hashPassword`, never stored in plain text", "behaviour"],
];

const args = process.argv.slice(2);
const dir = resolve(argValue(args, "--dir") ?? DEFAULT_DIR);
const provider = argValue(args, "--provider");

try {
  if (existsSync(dir)) {
    if (!args.includes("--force")) throw new Error(`${dir} already exists. Add --force to start it over.`);
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Creating the canteen demo in ${dir}\n`);
  cpSync(join(DEMO, "canteen"), dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
  run("npm", ["install", "--no-audit", "--no-fund"], dir);
  run("git", ["init", "-q"], dir);
  run("git", ["add", "-A"], dir);
  run("git", ["-c", "user.name=Canteen Dev", "-c", "user.email=dev@canteen.local", "commit", "-q", "-m", "Campus canteen app"], dir);
  console.log("");
  bd(["init", ...(provider ? ["--provider", provider] : [])], dir);
  console.log("");
  for (const [text, kind] of BELIEFS) bd(["pin", text, ...(kind ? ["--kind", kind] : [])], dir);
  console.log(`
The demo repo is ready. Next, one command per line:

  cd ${dir}
  node ${join(DEMO, "scenario.mjs")} lunch
  node ${resolve(DEMO, "..", "packages", "cli", "dist", "bd.js")} check
  node ${resolve(DEMO, "..", "packages", "cli", "dist", "bd.js")} dashboard

(If you ran npm link in packages/cli, "bd check" and "bd dashboard" work too.)`);
} catch (err) {
  console.error(`\nsetup failed: ${err.message}`);
  process.exit(1);
}
