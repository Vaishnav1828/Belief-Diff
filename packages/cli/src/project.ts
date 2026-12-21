import { BeliefStore, git, type StoredProbe, type Verdict } from "@belief-diff/core";
import { cardState, type CardJson } from "./state.js";
import type { ProjectRef } from "./registry.js";

/**
 * Everything the website shows for one project, kept apart the way the
 * site shows it: the idea side (beliefs, their history, your prompts) and
 * the code side (commits, checkpoints, diffs), joined by one timeline.
 * The same JSON is served live by `bd dashboard` and written to disk by
 * `bd export` for a static copy of the site.
 */

export type Health = "broken" | "weakened" | "ok" | "unchecked";

export interface ProjectSummary {
  slug: string;
  name: string;
  root: string;
  provider: string;
  branch?: string;
  beliefs: number;
  muted: number;
  broken: number;
  weakened: number;
  proven: number;
  fixed: number;
  holds: number;
  health: Health;
  commits: number;
  checks: number;
  lastActivity?: string;
  /** Beliefs that broke or weakened at each of the last checks, oldest first. */
  spark: number[];
  kinds: Record<string, number>;
}

export interface HistoryEntry {
  at: string;
  verdict: Verdict["verdict"];
  confidence: Verdict["confidence"];
  source: string;
  reason: string;
  baselineSha: string;
  currentSha: string;
  evidence: Verdict["evidence"];
  counterexample: string | null;
}

export interface BeliefJson {
  id: number;
  text: string;
  kind: string;
  criticality: string;
  sourceType: string;
  sourceRef: string;
  status: string;
  muted: boolean;
  createdAt: string;
  checkedAt: string | null;
  anchors: { file: string; symbol?: string }[];
  history: HistoryEntry[];
  probes: (StoredProbe & { summary?: string })[];
}

export interface DiffLine {
  /** "+" added, "-" removed, " " context. */
  t: "+" | "-" | " ";
  /** Line number on the old side. */
  a?: number;
  /** Line number on the new side. */
  b?: number;
  text: string;
}

export interface Hunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  binary: boolean;
  hunks: Hunk[];
  truncated: boolean;
}

export interface CommitJson {
  sha: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  body: string;
  additions: number;
  deletions: number;
  files: FileDiff[];
  /** Full diffs are kept for the newest commits only. */
  hasDiff: boolean;
}

export interface CheckpointJson {
  sha: string;
  reason: string;
  createdAt: string;
  files: number;
  additions: number;
  deletions: number;
  isBaseline: boolean;
}

export interface TimelineEvent {
  id: string;
  at: string;
  /** Which side of the project it belongs to. */
  side: "idea" | "code";
  kind: string;
  tone: "bad" | "warn" | "good" | "info";
  title: string;
  detail?: string;
  beliefId?: number;
  sha?: string;
}

export interface PromptJson {
  id: number;
  prompt: string;
  createdAt: string;
  checkpointSha: string;
}

export interface ProjectJson extends ProjectSummary {
  card: CardJson;
  beliefList: BeliefJson[];
  /** Beliefs you accepted (removed); only their text survives, from the timeline. */
  accepted: { id: number; text: string; at: string }[];
  commitList: CommitJson[];
  checkpoints: CheckpointJson[];
  /** What changed since the checkpoint: the diff the last check judged. */
  changes: { from: string; to?: string; files: FileDiff[] };
  prompts: PromptJson[];
  timeline: TimelineEvent[];
  generatedAt: string;
}

const MAX_COMMITS = 60;
const MAX_COMMIT_DIFFS = 30;
const MAX_LINES_PER_FILE = 600;

async function tryGit(root: string, args: string[]): Promise<string> {
  try {
    return await git(root, args);
  } catch {
    return "";
  }
}

/** Unquote a path git wrote in C-style quotes ("a b\\303\\251.js"). */
function unquote(p: string): string {
  if (!p.startsWith('"')) return p;
  const bytes: number[] = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") {
      const n = s[i + 1]!;
      if (/[0-7]/.test(n)) {
        bytes.push(parseInt(s.slice(i + 1, i + 4), 8));
        i += 3;
      } else {
        bytes.push(({ n: 10, t: 9, '"': 34, "\\": 92 } as Record<string, number>)[n] ?? n.charCodeAt(0));
        i += 1;
      }
    } else bytes.push(...Buffer.from(s[i]!));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Parse `git diff` output into files and hunks. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | undefined;
  let hunk: Hunk | undefined;
  let a = 0;
  let b = 0;
  let lines = 0;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = /^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/.exec(raw);
      f = {
        path: m ? unquote(m[2]!) : raw.slice(11),
        status: "modified",
        additions: 0,
        deletions: 0,
        binary: false,
        hunks: [],
        truncated: false,
      };
      if (m && m[1] !== m[2]) f.oldPath = unquote(m[1]!);
      files.push(f);
      hunk = undefined;
      lines = 0;
      continue;
    }
    if (!f) continue;
    if (!hunk) {
      if (raw.startsWith("new file mode")) f.status = "added";
      else if (raw.startsWith("deleted file mode")) f.status = "deleted";
      else if (raw.startsWith("rename from ")) {
        f.status = "renamed";
        f.oldPath = unquote(raw.slice(12));
      } else if (raw.startsWith("rename to ")) f.path = unquote(raw.slice(10));
      else if (raw.startsWith("Binary files")) f.binary = true;
      else if (raw.startsWith("+++ ") && raw !== "+++ /dev/null") f.path = unquote(raw.slice(4)).replace(/^b\//, "");
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      a = Number(h[1]);
      b = Number(h[2]);
      hunk = { header: raw, lines: [] };
      if (lines < MAX_LINES_PER_FILE) f.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const t = raw[0];
    if (t === "+") f.additions++;
    else if (t === "-") f.deletions++;
    if (t !== "+" && t !== "-" && t !== " ") continue; // "\ No newline at end of file"
    if (lines >= MAX_LINES_PER_FILE) {
      f.truncated = true;
      continue;
    }
    lines++;
    if (t === "+") hunk.lines.push({ t, b: b++, text: raw.slice(1) });
    else if (t === "-") hunk.lines.push({ t, a: a++, text: raw.slice(1) });
    else hunk.lines.push({ t: " ", a: a++, b: b++, text: raw.slice(1) });
  }
  return files;
}

const DIFF_ARGS = ["-M", "--no-color", "--no-ext-diff", "-U3"];

async function diffBetween(root: string, from: string, to: string): Promise<FileDiff[]> {
  return parseDiff(await tryGit(root, ["diff", ...DIFF_ARGS, from, to]));
}

async function commits(root: string): Promise<CommitJson[]> {
  const log = await tryGit(root, [
    "log",
    `--max-count=${MAX_COMMITS}`,
    "-M",
    "--numstat",
    "--format=%x1e%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%b%x1f",
    "HEAD",
  ]);
  const list: CommitJson[] = [];
  for (const chunk of log.split("\x1e").slice(1)) {
    const [sha, parents, author, date, subject, body, rest] = chunk.split("\x1f");
    const files: FileDiff[] = [];
    let additions = 0;
    let deletions = 0;
    for (const line of (rest ?? "").replace(/\r/g, "").split("\n")) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (!m) continue;
      const add = m[1] === "-" ? 0 : Number(m[1]);
      const del = m[2] === "-" ? 0 : Number(m[2]);
      additions += add;
      deletions += del;
      const rename = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(m[3]!) ?? /^()(.*) => (.*)()$/.exec(m[3]!);
      files.push({
        path: rename ? `${rename[1]}${rename[3]}${rename[4]}`.replace(/\/\//g, "/") : m[3]!,
        oldPath: rename ? `${rename[1]}${rename[2]}${rename[4]}`.replace(/\/\//g, "/") : undefined,
        status: rename ? "renamed" : "modified",
        additions: add,
        deletions: del,
        binary: m[1] === "-",
        hunks: [],
        truncated: false,
      });
    }
    list.push({
      sha: sha!,
      parents: (parents ?? "").split(" ").filter(Boolean),
      author: author ?? "",
      // Git writes "+05:30" offsets; the store writes UTC. One format so they sort together.
      date: date ? new Date(date).toISOString() : "",
      subject: subject ?? "",
      body: (body ?? "").trim(),
      additions,
      deletions,
      files,
      hasDiff: false,
    });
  }
  // Full diffs (with added/deleted status) for the newest commits.
  await Promise.all(
    list.slice(0, MAX_COMMIT_DIFFS).map(async (c) => {
      const out = await tryGit(root, ["show", "--format=", ...DIFF_ARGS, c.sha]);
      c.files = parseDiff(out);
      c.hasDiff = true;
    }),
  );
  return list;
}

function tone(v: Verdict["verdict"]): TimelineEvent["tone"] {
  return v === "broken" ? "bad" : v === "weakened" ? "warn" : v === "holds" ? "good" : "info";
}

function healthOf(card: CardJson): Health {
  if (card.items.some((i) => i.verdict?.verdict === "broken")) return "broken";
  if (card.items.length > 0) return "weakened";
  return card.current ? "ok" : "unchecked";
}

/** The whole project, for the project pages. */
export async function projectJson(ref: ProjectRef, extra: Partial<CardJson> = {}): Promise<ProjectJson> {
  const { root } = ref;
  const card = { ...(await cardState(root)), ...extra };
  const store = BeliefStore.open(root);
  try {
    const beliefs = store.beliefs();
    const verdicts = store.allVerdicts();
    const probes = store.allProbes();
    const events = store.events();
    const prompts = store.allPrompts();
    const checkpointRows = store.checkpoints();
    const baseline = store.baseline();

    const [commitList, branch, changes] = await Promise.all([
      commits(root),
      tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]).then((s) => s.trim() || undefined),
      baseline && card.current ? diffBetween(root, baseline, card.current) : Promise.resolve([]),
    ]);

    // Checkpoints: drop repeats of the same snapshot in a row (prompt hooks reuse it).
    const checkpoints: CheckpointJson[] = [];
    let prev: string | undefined;
    for (const c of checkpointRows) {
      if (c.sha === prev) continue;
      const stat = prev ? await tryGit(root, ["diff", "--shortstat", prev, c.sha]) : "";
      const n = (re: RegExp) => Number(re.exec(stat)?.[1] ?? 0);
      checkpoints.push({
        sha: c.sha,
        reason: c.reason,
        createdAt: c.createdAt,
        files: n(/(\d+) files? changed/),
        additions: n(/(\d+) insertion/),
        deletions: n(/(\d+) deletion/),
        isBaseline: false,
      });
      prev = c.sha;
    }
    const lastBase = [...checkpoints].reverse().find((c) => c.sha === baseline);
    if (lastBase) lastBase.isBaseline = true;

    const beliefList: BeliefJson[] = beliefs.map((b) => {
      const mine = probes.filter((p) => p.beliefId === b.id);
      return {
        id: b.id,
        text: b.text,
        kind: b.kind,
        criticality: b.criticality,
        sourceType: b.sourceType,
        sourceRef: b.sourceRef,
        status: b.status,
        muted: b.muted,
        createdAt: b.createdAt,
        checkedAt: b.checkedAt,
        anchors: b.anchors.map((a) => ({ file: a.file, symbol: a.symbol ?? undefined })),
        history: verdicts
          .filter((v) => v.beliefId === b.id)
          .map((v) => ({
            at: v.createdAt,
            verdict: v.verdict.verdict,
            confidence: v.verdict.confidence,
            source: v.source,
            reason: v.verdict.reason,
            baselineSha: v.baselineSha,
            currentSha: v.currentSha,
            evidence: v.verdict.evidence,
            counterexample: v.verdict.counterexample,
          })),
        probes: mine.map((p) => {
          const item = card.items.find((i) => i.id === b.id) ?? card.fixed.find((i) => i.id === b.id);
          return item?.probe?.id === p.id ? { ...p, summary: item.probe.summary } : p;
        }),
      };
    });

    // The timeline: both sides, newest first.
    const timeline: TimelineEvent[] = [];
    for (const b of beliefs) {
      timeline.push({
        id: `belief-${b.id}`,
        at: b.createdAt,
        side: "idea",
        kind: "belief",
        tone: "info",
        title:
          b.sourceType === "pin"
            ? `Pinned belief #${b.id}`
            : b.sourceType === "prompt"
              ? `Picked up belief #${b.id} from your prompt`
              : `Picked up belief #${b.id} from a code comment`,
        detail: b.text,
        beliefId: b.id,
      });
    }
    for (const p of prompts) {
      timeline.push({ id: `prompt-${p.id}`, at: p.createdAt, side: "idea", kind: "prompt", tone: "info", title: "You asked your agent", detail: p.prompt });
    }
    for (const c of commitList) {
      timeline.push({
        id: `commit-${c.sha}`,
        at: c.date,
        side: "code",
        kind: "commit",
        tone: "info",
        title: c.subject || "(no message)",
        detail: `${c.author} · ${c.files.length} file${c.files.length === 1 ? "" : "s"} · +${c.additions} −${c.deletions}`,
        sha: c.sha,
      });
    }
    for (const c of checkpoints) {
      timeline.push({
        id: `checkpoint-${c.sha}-${c.createdAt}`,
        at: c.createdAt,
        side: "code",
        kind: "checkpoint",
        tone: "info",
        title:
          c.reason === "init"
            ? "Belief Diff set up: first checkpoint"
            : c.reason === "ack"
              ? "New checkpoint after closing the card"
              : "Checkpoint before an agent task",
        detail: c.files ? `${c.files} files changed since the previous checkpoint` : undefined,
        sha: c.sha,
      });
    }
    const text = new Map(beliefs.map((b) => [b.id, b.text]));
    for (const v of verdicts) {
      // "Holds" from the judge is the normal case; the check event sums those up.
      if (v.verdict.verdict === "holds" && v.source !== "probe") continue;
      if (v.source === "probe" && v.verdict.verdict === "holds") continue; // the probe event says it
      if (v.source === "probe" && events.some((e) => e.kind === "probe" && e.beliefId === v.beliefId && Math.abs(Date.parse(e.createdAt) - Date.parse(v.createdAt)) < 5000)) continue;
      timeline.push({
        id: `verdict-${v.id}`,
        at: v.createdAt,
        side: "idea",
        kind: "verdict",
        tone: tone(v.verdict.verdict),
        title:
          v.source === "probe"
            ? `#${v.beliefId} PROVEN BROKEN: a probe test passed before and fails now`
            : v.source === "static"
              ? `#${v.beliefId} broke: ${v.verdict.reason}`
              : `#${v.beliefId} ${v.verdict.verdict === "weakened" ? "weakened" : "broke"}`,
        detail: v.source === "static" ? text.get(v.beliefId) : `${text.get(v.beliefId) ?? ""}${v.verdict.reason ? ` · ${v.verdict.reason}` : ""}`,
        beliefId: v.beliefId,
        sha: v.currentSha,
      });
    }
    for (const e of events) {
      const detail = e.kind === "check" ? undefined : e.detail;
      let t: TimelineEvent["tone"] = "info";
      if (e.kind === "probe") t = e.title.includes("holds again") ? "good" : "bad";
      if (e.kind === "check") t = e.title.endsWith("all hold") ? "good" : "warn";
      if (e.kind === "pin-test") t = "good";
      timeline.push({
        id: `event-${e.id}`,
        at: e.createdAt,
        side: e.kind === "ack" ? "code" : "idea",
        kind: e.kind,
        tone: t,
        title: e.title,
        detail,
        beliefId: e.beliefId,
        sha: e.sha,
      });
    }
    // Same instant: the code change comes before what was found in it.
    const order = (k: string) => (["commit", "checkpoint", "prompt"].includes(k) ? 0 : k === "check" ? 2 : 1);
    timeline.sort((x, y) => (x.at === y.at ? order(y.kind) - order(x.kind) : y.at.localeCompare(x.at)));

    const checkEvents = events.filter((e) => e.kind === "check");
    const spark = checkEvents.slice(-12).map((e) => {
      try {
        return (JSON.parse(e.detail ?? "{}") as { broken?: number[] }).broken?.length ?? 0;
      } catch {
        return 0;
      }
    });
    const kinds: Record<string, number> = {};
    for (const b of beliefs) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1;

    return {
      slug: ref.slug,
      name: ref.name,
      root,
      provider: card.provider,
      branch,
      beliefs: beliefs.filter((b) => !b.muted).length,
      muted: beliefs.filter((b) => b.muted).length,
      broken: card.items.filter((i) => i.verdict?.verdict === "broken").length,
      weakened: card.items.filter((i) => i.verdict?.verdict === "weakened").length,
      proven: card.items.filter((i) => i.source === "probe").length,
      fixed: card.fixed.length,
      holds: card.holds,
      health: healthOf(card),
      commits: commitList.length,
      checks: checkEvents.length,
      lastActivity: timeline[0]?.at,
      spark,
      kinds,
      card,
      beliefList,
      accepted: events
        .filter((e) => e.kind === "accept" && e.beliefId !== undefined)
        .map((e) => ({ id: e.beliefId!, text: e.detail ?? "", at: e.createdAt })),
      commitList,
      checkpoints,
      changes: { from: baseline ?? "", to: card.current, files: changes },
      prompts: prompts.map((p) => ({ id: p.id, prompt: p.prompt, createdAt: p.createdAt, checkpointSha: p.checkpointSha })),
      timeline,
      generatedAt: new Date().toISOString(),
    };
  } finally {
    store.close();
  }
}

/** The short form for the projects list. */
export function summary(p: ProjectJson): ProjectSummary {
  const keys: (keyof ProjectSummary)[] = [
    "slug", "name", "root", "provider", "branch", "beliefs", "muted", "broken", "weakened", "proven",
    "fixed", "holds", "health", "commits", "checks", "lastActivity", "spark", "kinds",
  ];
  return Object.fromEntries(keys.map((k) => [k, p[k]])) as unknown as ProjectSummary;
}
