import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectJson, summary, type ProjectJson } from "./project.js";
import { listProjects, type ProjectRef } from "./registry.js";

/**
 * `bd export`: write the website as plain files, read-only, with the data
 * baked in. Put the folder on GitHub Pages (or any static host) to share a
 * project's beliefs and history without running anything.
 */

const DIST = fileURLToPath(new URL("../../dashboard/dist/", import.meta.url));

/** Swap local paths for short ones, so an export doesn't publish your folder layout or user name. */
export function scrub(json: string, root: string): string {
  const swaps: [string, string][] = [
    [root, "."],
    [resolve(root), "."],
    [homedir(), "~"],
  ];
  let out = json;
  for (const [from, to] of swaps) {
    if (!from || from === "/" || from.length < 3) continue;
    for (const variant of new Set([from, from.replace(/\\/g, "/")])) {
      const encoded = JSON.stringify(variant).slice(1, -1);
      out = out.split(encoded).join(to);
    }
  }
  return out;
}

export interface ExportResult {
  dir: string;
  projects: ProjectJson[];
  withSite: boolean;
}

export async function exportSite(
  root: string,
  opts: { out: string; all?: boolean; keepPaths?: boolean; dataOnly?: boolean },
): Promise<ExportResult> {
  const dir = resolve(opts.out);
  const refs: ProjectRef[] = opts.all ? listProjects(root) : listProjects(root).slice(0, 1);
  const projects = await Promise.all(refs.map((r) => projectJson(r)));
  const withSite = !opts.dataOnly && existsSync(join(DIST, "index.html"));
  if (!opts.dataOnly && !withSite) {
    throw new Error("The website isn't built yet. In the belief-diff repo, run: npm run build");
  }
  mkdirSync(join(dir, "data"), { recursive: true });
  if (withSite) cpSync(DIST, dir, { recursive: true });
  const write = (name: string, value: unknown, r: string) => {
    const text = JSON.stringify(value);
    writeFileSync(join(dir, "data", name), (opts.keepPaths ? text : scrub(text, r)) + "\n");
  };
  for (const p of projects) {
    // Nothing can run in a static copy.
    p.card.checking = false;
    p.card.fixRun = undefined;
    write(`${p.slug}.json`, p, p.root);
  }
  writeFileSync(
    join(dir, "data", "projects.json"),
    JSON.stringify({
      live: false,
      home: projects[0]?.slug,
      exportedAt: new Date().toISOString(),
      projects: projects.map((p) => JSON.parse(opts.keepPaths ? JSON.stringify(summary(p)) : scrub(JSON.stringify(summary(p)), p.root))),
    }) + "\n",
  );
  // GitHub Pages runs Jekyll unless told not to, and Jekyll skips some files.
  if (withSite) writeFileSync(join(dir, ".nojekyll"), "");
  return { dir, projects, withSite };
}
