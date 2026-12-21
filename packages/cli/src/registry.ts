import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { STORE_DIR } from "@belief-diff/core";

/**
 * The list of repos you use Belief Diff in, so `bd dashboard` can show every
 * project, not only the one you started it from. It lives in your home
 * folder (~/.belief-diff/projects.json; BD_HOME moves it) and holds paths
 * only: each repo's beliefs stay in that repo's own .belief-diff/.
 */

interface RegistryFile {
  projects: { root: string; addedAt: string }[];
}

export interface ProjectRef {
  slug: string;
  name: string;
  root: string;
}

function registryPath(): string {
  return join(process.env.BD_HOME ?? join(homedir(), ".belief-diff"), "projects.json");
}

function read(): RegistryFile {
  try {
    const data = JSON.parse(readFileSync(registryPath(), "utf8")) as RegistryFile;
    return Array.isArray(data.projects) ? data : { projects: [] };
  } catch {
    return { projects: [] };
  }
}

const same = (a: string, b: string) =>
  process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** Remember a repo. Never throws: the list is a convenience. */
export function registerProject(root: string): void {
  try {
    const data = read();
    if (data.projects.some((p) => same(p.root, root))) return;
    data.projects.push({ root: resolve(root), addedAt: new Date().toISOString() });
    mkdirSync(join(registryPath(), ".."), { recursive: true });
    writeFileSync(registryPath(), JSON.stringify(data, null, 2) + "\n");
  } catch {
    // A read-only home folder shouldn't stop anything.
  }
}

export function forgetProject(root: string): boolean {
  const data = read();
  const kept = data.projects.filter((p) => !same(p.root, root));
  if (kept.length === data.projects.length) return false;
  writeFileSync(registryPath(), JSON.stringify({ projects: kept }, null, 2) + "\n");
  return true;
}

/** A URL-safe name for a repo, from its folder name. */
export function slugFor(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "project"
  );
}

/**
 * The projects to show: `first` (the repo `bd dashboard` was started in)
 * and then every registered repo that still has a belief store. Slugs are
 * unique: a second "api" folder becomes "api-2".
 */
export function listProjects(first?: string): ProjectRef[] {
  const roots: string[] = [];
  for (const r of [...(first ? [first] : []), ...read().projects.map((p) => p.root)]) {
    if (!roots.some((x) => same(x, r)) && existsSync(join(r, STORE_DIR, "beliefs.db"))) roots.push(r);
  }
  const used = new Set<string>();
  return roots.map((root) => {
    const name = basename(resolve(root)) || root;
    let slug = slugFor(name);
    for (let n = 2; used.has(slug); n++) slug = `${slugFor(name)}-${n}`;
    used.add(slug);
    return { slug, name, root };
  });
}
