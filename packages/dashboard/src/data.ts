import type { CardState, ProjectJson, ProjectsIndex } from "./types.js";

/**
 * Where the site's data comes from. Started by `bd dashboard`, it's a live
 * API on your machine and the buttons work. Exported with `bd export` (or the
 * GitHub Pages demo), it's JSON files next to the page and the site is
 * read-only. The site asks the API first and falls back to the files.
 */

let mode: "live" | "static" | undefined;

export function isLive(): boolean {
  return mode === "live";
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.includes("json")) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

export async function loadProjects(): Promise<ProjectsIndex> {
  if (mode !== "static") {
    try {
      const live = await getJson<ProjectsIndex>("api/projects");
      mode = "live";
      return live;
    } catch (err) {
      if (mode === "live") throw err;
    }
  }
  const files = await getJson<ProjectsIndex>("data/projects.json");
  mode = "static";
  return { ...files, live: false };
}

export async function loadProject(slug: string): Promise<ProjectJson> {
  if (mode === undefined) await loadProjects();
  const s = encodeURIComponent(slug);
  return getJson<ProjectJson>(mode === "live" ? `api/projects/${s}` : `data/${s}.json`);
}

export async function post<T = unknown>(slug: string, path: string): Promise<T> {
  if (mode !== "live") throw new Error("This is a read-only copy of the site. Run bd dashboard in the repo to use the buttons.");
  const res = await fetch(`api/projects/${encodeURIComponent(slug)}${path}`, { method: "POST", headers: { "X-Belief-Diff": "1" } });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export type ActionResult = { result: any; state: CardState };
