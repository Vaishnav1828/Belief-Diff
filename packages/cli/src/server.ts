import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BeliefStore, runCheck, type Provider } from "@belief-diff/core";
import { acceptBelief, closeCard, logFix, pinProbe, reprobe, startFixRun, writeFixPrompt } from "./actions.js";
import { providerFor, readConfig } from "./config.js";
import { projectJson, summary, type ProjectJson } from "./project.js";
import { listProjects, registerProject, type ProjectRef } from "./registry.js";
import { cardState, type CardJson, type FixRun } from "./state.js";

export type { CardJson, ItemJson } from "./state.js";

/**
 * The local dashboard: a small JSON API over the belief store plus the
 * built React app. It listens on 127.0.0.1 only, and every request that
 * changes something must carry an X-Belief-Diff header, which a web page on
 * another site can't send without a CORS preflight this server never allows.
 */

export const DEFAULT_PORT = 4777;
const DIST = fileURLToPath(new URL("../../dashboard/dist/", import.meta.url));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export interface DashboardOptions {
  port?: number;
  /** Injected in tests. */
  provider?: Provider;
}

export async function startDashboard(root: string, opts: DashboardOptions = {}) {
  registerProject(root);
  /** What a running dashboard knows beyond the store, per project: a check or a fix in progress. */
  const live = new Map<string, { checking: boolean; fixRun?: FixRun }>();
  const liveFor = (r: string) => {
    let l = live.get(r);
    if (!l) live.set(r, (l = { checking: false }));
    return l;
  };

  const withStore = <T>(r: string, fn: (store: BeliefStore) => T): T => {
    const store = BeliefStore.open(r);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };

  function projects(): ProjectRef[] {
    return listProjects(root);
  }

  function project(slug: string): ProjectRef {
    const p = projects().find((x) => x.slug === slug);
    if (!p) throw new HttpError(404, `No project "${slug}".`);
    return p;
  }

  async function state(r: string): Promise<CardJson> {
    const l = liveFor(r);
    return { ...(await cardState(r, r === root ? opts.provider : undefined)), checking: l.checking, fixRun: l.fixRun };
  }

  async function full(p: ProjectRef): Promise<ProjectJson> {
    const l = liveFor(p.root);
    const data = await projectJson(p, { checking: l.checking, fixRun: l.fixRun });
    if (p.root === root && opts.provider) data.provider = data.card.provider = `${opts.provider.name}/${opts.provider.modelFor("judge")}`;
    return data;
  }

  async function check(r: string): Promise<void> {
    const l = liveFor(r);
    if (l.checking) throw new Error("A check is already running.");
    l.checking = true;
    const store = BeliefStore.open(r);
    try {
      const config = readConfig(r);
      await runCheck(r, store, {
        provider: (r === root ? opts.provider : undefined) ?? providerFor(r),
        maxJudged: config.maxJudged,
        probes: config.probes,
        maxProbes: config.maxProbes,
        probeSettings: config.probe,
      });
    } finally {
      store.close();
      l.checking = false;
    }
  }

  async function ack(r: string): Promise<void> {
    const store = BeliefStore.open(r);
    try {
      await closeCard(r, store);
    } finally {
      store.close();
    }
    liveFor(r).fixRun = undefined;
  }

  async function action(r: string, id: number, name: string): Promise<unknown> {
    const l = liveFor(r);
    switch (name) {
      case "accept":
        return { text: withStore(r, (s) => acceptBelief(s, id)) };
      case "mute":
      case "unmute":
        return {
          ok: withStore(r, (s) => {
            const ok = s.setMuted(id, name === "mute");
            if (ok) s.addEvent({ kind: name, beliefId: id, title: `${name === "mute" ? "Muted" : "Unmuted"} #${id}` });
            return ok;
          }),
        };
      case "probe": {
        const store = BeliefStore.open(r);
        try {
          const { run, status } = await reprobe(r, store, id);
          return { passed: run.passed, status, output: run.output };
        } finally {
          store.close();
        }
      }
      case "pin":
        return withStore(r, (s) => pinProbe(r, s, id));
      case "fix-prompt":
        return withStore(r, (s) => writeFixPrompt(r, s, id));
      case "fix": {
        if (l.fixRun?.running) throw new Error("A fix is already running.");
        const { path, prompt } = withStore(r, (s) => {
          const written = writeFixPrompt(r, s, id);
          logFix(s, id, written.path);
          return written;
        });
        const run: FixRun = { beliefId: id, running: true, output: "", prompt, promptPath: path };
        l.fixRun = run;
        void startFixRun(r, path, (chunk) => {
          run.output = (run.output + chunk).slice(-20_000);
        }).then((code) => {
          run.running = false;
          run.exitCode = code;
        });
        return { started: true, promptPath: path };
      }
      default:
        throw new HttpError(404, `Unknown action "${name}".`);
    }
  }

  /** Routes for one project, under /api/ (the project you started from) or /api/projects/<slug>/. */
  async function projectRoutes(req: IncomingMessage, res: ServerResponse, p: ProjectRef, rest: string): Promise<void> {
    if (req.method === "GET" && rest === "") return json(res, 200, await full(p));
    if (req.method === "GET" && rest === "/state") return json(res, 200, await state(p.root));
    if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
    if (req.headers["x-belief-diff"] !== "1") throw new HttpError(403, "Missing X-Belief-Diff header.");
    if (rest === "/check") {
      await check(p.root);
      return json(res, 200, await state(p.root));
    }
    if (rest === "/ack") {
      await ack(p.root);
      return json(res, 200, await state(p.root));
    }
    const m = /^\/beliefs\/(\d+)\/([a-z-]+)$/.exec(rest);
    if (m) {
      const result = await action(p.root, Number(m[1]), m[2]!);
      return json(res, 200, { result, state: await state(p.root) });
    }
    throw new HttpError(404, "Not found.");
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method === "GET" && url.pathname === "/api/projects") {
      const list = await Promise.all(projects().map(async (p) => summary(await full(p))));
      return json(res, 200, { live: true, home: projects()[0]?.slug, projects: list });
    }
    const m = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (m) return projectRoutes(req, res, project(decodeURIComponent(m[1]!)), m[2] ?? "");
    // The older routes, for the project `bd dashboard` was started in.
    const here = projects()[0]!;
    return projectRoutes(req, res, here, url.pathname.slice(4));
  }

  function serveStatic(res: ServerResponse, pathname: string): void {
    if (!existsSync(join(DIST, "index.html"))) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("The dashboard isn't built yet. In the belief-diff repo, run:\n\n  npm run build\n");
      return;
    }
    const rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
    let file = join(DIST, rel);
    if (!file.startsWith(DIST.endsWith(sep) ? DIST : DIST + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(DIST, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  }

  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") {
      res.writeHead(403).end("Forbidden host.");
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handle = url.pathname.startsWith("/api/") ? handleApi(req, res, url) : Promise.resolve(serveStatic(res, url.pathname));
    handle.catch((err: Error) => json(res, err instanceof HttpError ? err.status : 500, { error: err.message }));
  });

  const port = await listen(server, opts.port ?? DEFAULT_PORT);
  return { server, port, url: `http://127.0.0.1:${port}/` };
}

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Listen on the port, or the next free one if it's taken. Port 0 picks any free port. */
function listen(server: ReturnType<typeof createServer>, port: number, tries = 10): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE" && tries > 1 && port !== 0) resolve(listen(server, port + 1, tries - 1));
      else reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}
