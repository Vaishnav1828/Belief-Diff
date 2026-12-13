import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BeliefStore,
  cardItems,
  failureLine,
  git,
  runCheck,
  snapshot,
  storedResults,
  type BeliefResult,
  type Provider,
  type StoredProbe,
} from "@belief-diff/core";
import { acceptBelief, pinProbe, reprobe, startFixRun, writeFixPrompt } from "./actions.js";
import { label, probeLine } from "./card.js";
import { providerFor, readConfig } from "./config.js";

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
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export interface CardJson {
  root: string;
  baseline: string;
  current?: string;
  provider: string;
  changedFiles: string[];
  totalBeliefs: number;
  items: ItemJson[];
  /** Beliefs fixed since the card opened: a probe that failed now passes. */
  fixed: ItemJson[];
  holds: number;
  untouched: number;
  undecided: ItemJson[];
  checking: boolean;
  fixRun?: FixRun;
}

export interface ItemJson {
  id: number;
  text: string;
  kind: string;
  criticality: string;
  sourceType: string;
  sourceRef: string;
  label?: string;
  verdict?: BeliefResult["verdict"];
  source?: string;
  probe?: StoredProbe & { summary?: string; failure?: string };
  note?: string;
}

interface FixRun {
  beliefId: number;
  running: boolean;
  exitCode?: number;
  output: string;
  prompt: string;
  promptPath: string;
}

function item(r: BeliefResult): ItemJson {
  const b = r.belief;
  return {
    id: b.id,
    text: b.text,
    kind: b.kind,
    criticality: b.criticality,
    sourceType: b.sourceType,
    sourceRef: b.sourceRef,
    label: r.verdict ? label(r) : undefined,
    verdict: r.verdict,
    source: r.source,
    probe: r.probe
      ? { ...r.probe, summary: probeLine(r), failure: r.probe.after && !r.probe.after.passed ? failureLine(r.probe.after.output) : undefined }
      : undefined,
    note: r.error ?? r.skipped,
  };
}

export interface DashboardOptions {
  port?: number;
  /** Injected in tests. */
  provider?: Provider;
}

export async function startDashboard(root: string, opts: DashboardOptions = {}) {
  let checking = false;
  let fixRun: FixRun | undefined;

  const withStore = <T>(fn: (store: BeliefStore) => T): T => {
    const store = BeliefStore.open(root);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };

  async function state(): Promise<CardJson> {
    const store = BeliefStore.open(root);
    try {
      const { baseline, current, results } = storedResults(store);
      const changedFiles = current
        ? (await git(root, ["diff", "--name-only", baseline, current])).split("\n").filter(Boolean)
        : [];
      const fixed = results.filter((r) => r.verdict?.verdict === "holds" && r.source === "probe");
      const holds = results.filter((r) => r.verdict?.verdict === "holds" && r.source !== "probe").length;
      return {
        root,
        baseline,
        current,
        provider: (() => {
          try {
            const p = opts.provider ?? providerFor(root);
            return `${p.name}/${p.modelFor("judge")}`;
          } catch {
            return "not configured";
          }
        })(),
        changedFiles,
        totalBeliefs: results.length,
        items: cardItems(results).map(item),
        fixed: fixed.map(item),
        holds,
        untouched: results.filter((r) => r.skipped === "not touched by the change").length,
        undecided: results
          .filter((r) => (r.skipped && r.skipped !== "not touched by the change") || r.error || r.verdict?.verdict === "unknown")
          .map(item),
        checking,
        fixRun,
      };
    } finally {
      store.close();
    }
  }

  async function check(): Promise<void> {
    if (checking) throw new Error("A check is already running.");
    checking = true;
    const store = BeliefStore.open(root);
    try {
      const config = readConfig(root);
      await runCheck(root, store, {
        provider: opts.provider ?? providerFor(root),
        maxJudged: config.maxJudged,
        probes: config.probes,
        maxProbes: config.maxProbes,
        probeSettings: config.probe,
      });
    } finally {
      store.close();
      checking = false;
    }
  }

  async function action(id: number, name: string): Promise<unknown> {
    switch (name) {
      case "accept":
        return { text: withStore((s) => acceptBelief(s, id)) };
      case "mute":
        return { ok: withStore((s) => s.setMuted(id, true)) };
      case "probe": {
        const store = BeliefStore.open(root);
        try {
          const { run, status } = await reprobe(root, store, id);
          return { passed: run.passed, status, output: run.output };
        } finally {
          store.close();
        }
      }
      case "pin":
        return withStore((s) => pinProbe(root, s, id));
      case "fix-prompt":
        return withStore((s) => writeFixPrompt(root, s, id));
      case "fix": {
        if (fixRun?.running) throw new Error("A fix is already running.");
        const { path, prompt } = withStore((s) => writeFixPrompt(root, s, id));
        const run: FixRun = { beliefId: id, running: true, output: "", prompt, promptPath: path };
        fixRun = run;
        void startFixRun(root, path, (chunk) => {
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

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method === "GET" && url.pathname === "/api/state") return json(res, 200, await state());
    if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
    if (req.headers["x-belief-diff"] !== "1") throw new HttpError(403, "Missing X-Belief-Diff header.");
    if (url.pathname === "/api/check") {
      await check();
      return json(res, 200, await state());
    }
    if (url.pathname === "/api/ack") {
      const sha = await snapshot(root, "baseline");
      withStore((s) => {
        s.addCheckpoint(sha, "ack");
        s.setBaseline(sha);
        for (const b of s.beliefs()) s.setStatus(b.id, "unknown", sha);
      });
      fixRun = undefined;
      return json(res, 200, await state());
    }
    const m = /^\/api\/beliefs\/(\d+)\/([a-z-]+)$/.exec(url.pathname);
    if (m) {
      const result = await action(Number(m[1]), m[2]!);
      return json(res, 200, { result, state: await state() });
    }
    throw new HttpError(404, "Not found.");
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
