import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Anchor, BeliefKind, BeliefSourceType, BeliefStatus, Criticality } from "./belief.js";
import type { Verdict } from "./judge.js";
import type { ProbeOutcome, ProbeRun } from "./probe.js";

/**
 * Local belief store: one SQLite file per repository in .belief-diff/.
 * Uses Node's built-in SQLite, so there is nothing native to compile.
 */

export const STORE_DIR = ".belief-diff";
export const MAX_ACTIVE_BELIEFS = 50;

export interface StoredBelief {
  id: number;
  text: string;
  kind: BeliefKind;
  anchors: Anchor[];
  sourceType: BeliefSourceType;
  sourceRef: string;
  criticality: Criticality;
  status: BeliefStatus;
  muted: boolean;
  createdAt: string;
  /** Snapshot the status was last checked at. */
  checkedAt: string | null;
}

export interface Checkpoint {
  id: number;
  sha: string;
  reason: string;
  createdAt: string;
}

export interface StoredVerdict {
  id: number;
  beliefId: number;
  baselineSha: string;
  currentSha: string;
  verdict: Verdict;
  /** "static" or "judge". */
  source: string;
  createdAt: string;
}

export interface StoredProbe {
  id: number;
  beliefId: number;
  baselineSha: string;
  currentSha: string;
  path: string;
  code: string;
  checks: string;
  outcome: ProbeOutcome;
  before?: ProbeRun;
  after?: ProbeRun;
  attempts: number;
  error?: string;
  createdAt: string;
}

/**
 * Something you did that the other tables don't keep on their own: a check
 * run, an accepted belief (the belief row is deleted), a pin, a fix run, a
 * closed card. The website's timeline reads these next to verdicts and probes.
 */
export interface StoredEvent {
  id: number;
  kind: "check" | "accept" | "pin-test" | "fix" | "probe" | "ack" | "mute" | "unmute";
  beliefId?: number;
  sha?: string;
  title: string;
  detail?: string;
  createdAt: string;
}

export interface PendingPrompt {
  id: number;
  sessionId: string;
  prompt: string;
  checkpointSha: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS beliefs (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  norm TEXT NOT NULL,
  kind TEXT NOT NULL,
  anchors TEXT NOT NULL DEFAULT '[]',
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  criticality TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  muted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  checked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS beliefs_norm ON beliefs(norm);

CREATE TABLE IF NOT EXISTS checkpoints (
  id INTEGER PRIMARY KEY,
  sha TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompts (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  checkpoint_sha TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS verdicts (
  id INTEGER PRIMARY KEY,
  belief_id INTEGER NOT NULL REFERENCES beliefs(id) ON DELETE CASCADE,
  baseline_sha TEXT NOT NULL,
  current_sha TEXT NOT NULL,
  verdict TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'judge',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS verdicts_lookup ON verdicts(belief_id, baseline_sha, current_sha);

CREATE TABLE IF NOT EXISTS probes (
  id INTEGER PRIMARY KEY,
  belief_id INTEGER NOT NULL REFERENCES beliefs(id) ON DELETE CASCADE,
  baseline_sha TEXT NOT NULL,
  current_sha TEXT NOT NULL,
  path TEXT NOT NULL,
  code TEXT NOT NULL,
  checks TEXT NOT NULL,
  outcome TEXT NOT NULL,
  before_run TEXT,
  after_run TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS probes_lookup ON probes(belief_id, baseline_sha, current_sha);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  belief_id INTEGER,
  sha TEXT,
  title TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** Lowercase, collapse whitespace and drop punctuation, so near-identical beliefs dedupe. */
export function normalizeBelief(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9/._\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type Row = Record<string, unknown>;

function toBelief(r: Row): StoredBelief {
  return {
    id: Number(r.id),
    text: String(r.text),
    kind: r.kind as BeliefKind,
    anchors: JSON.parse(String(r.anchors)) as Anchor[],
    sourceType: r.source_type as BeliefSourceType,
    sourceRef: String(r.source_ref),
    criticality: r.criticality as Criticality,
    status: r.status as BeliefStatus,
    muted: Number(r.muted) === 1,
    createdAt: String(r.created_at),
    checkedAt: r.checked_at === null ? null : String(r.checked_at),
  };
}

function toProbe(r: Row): StoredProbe {
  return {
    id: Number(r.id),
    beliefId: Number(r.belief_id),
    baselineSha: String(r.baseline_sha),
    currentSha: String(r.current_sha),
    path: String(r.path),
    code: String(r.code),
    checks: String(r.checks),
    outcome: r.outcome as ProbeOutcome,
    before: r.before_run ? (JSON.parse(String(r.before_run)) as ProbeRun) : undefined,
    after: r.after_run ? (JSON.parse(String(r.after_run)) as ProbeRun) : undefined,
    attempts: Number(r.attempts),
    error: r.error === null ? undefined : String(r.error),
    createdAt: String(r.created_at),
  };
}

export interface NewBelief {
  text: string;
  kind: BeliefKind;
  anchors: Anchor[];
  sourceType: BeliefSourceType;
  sourceRef: string;
  criticality: Criticality;
}

export type AddResult =
  | { added: true; belief: StoredBelief }
  | { added: false; reason: "duplicate" | "cap"; existing?: StoredBelief };

export class BeliefStore {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // Hooks, the CLI and VS Code can open the store at the same moment: wait for the lock instead of failing.
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
  }

  /** Open (creating if needed) the store for a repository root. */
  static open(root: string): BeliefStore {
    const dir = join(root, STORE_DIR);
    mkdirSync(dir, { recursive: true });
    return new BeliefStore(join(dir, "beliefs.db"));
  }

  close(): void {
    this.db.close();
  }

  private now(): string {
    return new Date().toISOString();
  }

  // Beliefs

  addBelief(b: NewBelief): AddResult {
    const norm = normalizeBelief(b.text);
    const existing = this.db.prepare("SELECT * FROM beliefs WHERE norm = ?").get(norm) as Row | undefined;
    if (existing) {
      // A pin always wins over a captured belief with the same text.
      if (b.sourceType === "pin" && existing.source_type !== "pin") {
        this.db
          .prepare("UPDATE beliefs SET source_type = 'pin', source_ref = ?, muted = 0 WHERE id = ?")
          .run(b.sourceRef, Number(existing.id));
      }
      return { added: false, reason: "duplicate", existing: toBelief(existing) };
    }
    if (b.sourceType !== "pin" && this.activeBeliefs().length >= MAX_ACTIVE_BELIEFS) {
      return { added: false, reason: "cap" };
    }
    const info = this.db
      .prepare(
        `INSERT INTO beliefs (text, norm, kind, anchors, source_type, source_ref, criticality, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(b.text, norm, b.kind, JSON.stringify(b.anchors), b.sourceType, b.sourceRef, b.criticality, this.now());
    return { added: true, belief: this.belief(Number(info.lastInsertRowid))! };
  }

  belief(id: number): StoredBelief | undefined {
    const row = this.db.prepare("SELECT * FROM beliefs WHERE id = ?").get(id) as Row | undefined;
    return row ? toBelief(row) : undefined;
  }

  beliefs(): StoredBelief[] {
    return (this.db.prepare("SELECT * FROM beliefs ORDER BY id").all() as Row[]).map(toBelief);
  }

  /** Beliefs that are checked: everything not muted. */
  activeBeliefs(): StoredBelief[] {
    return this.beliefs().filter((b) => !b.muted);
  }

  /** Mark a belief as pinned by the developer (for example when its probe becomes a real test). */
  markPinned(id: number, ref: string): void {
    this.db.prepare("UPDATE beliefs SET source_type = 'pin', source_ref = ?, muted = 0 WHERE id = ?").run(ref, id);
  }

  setMuted(id: number, muted: boolean): boolean {
    return this.db.prepare("UPDATE beliefs SET muted = ? WHERE id = ?").run(muted ? 1 : 0, id).changes > 0;
  }

  removeBelief(id: number): boolean {
    return this.db.prepare("DELETE FROM beliefs WHERE id = ?").run(id).changes > 0;
  }

  setStatus(id: number, status: BeliefStatus, checkedAt: string): void {
    this.db.prepare("UPDATE beliefs SET status = ?, checked_at = ? WHERE id = ?").run(status, checkedAt, id);
  }

  // Checkpoints

  addCheckpoint(sha: string, reason: string): Checkpoint {
    const info = this.db
      .prepare("INSERT INTO checkpoints (sha, reason, created_at) VALUES (?, ?, ?)")
      .run(sha, reason, this.now());
    return { id: Number(info.lastInsertRowid), sha, reason, createdAt: this.now() };
  }

  /**
   * The baseline is "what you know": the snapshot the next check compares
   * against. It moves when you run `bd init` or close the card (`bd ack`).
   */
  setBaseline(sha: string): void {
    this.setMeta("baseline", sha);
    // Verdicts from before this point belong to an older card, even if the code comes back to the same snapshot.
    const { last } = this.db.prepare("SELECT COALESCE(MAX(id), 0) AS last FROM verdicts").get() as { last: number };
    this.setMeta("verdict_floor", String(last));
  }

  baseline(): string | undefined {
    return this.meta("baseline");
  }

  // Prompts captured by the UserPromptSubmit hook, processed by the extractor

  addPrompt(sessionId: string, prompt: string, checkpointSha: string): number {
    const info = this.db
      .prepare("INSERT INTO prompts (session_id, prompt, checkpoint_sha, created_at) VALUES (?, ?, ?, ?)")
      .run(sessionId, prompt, checkpointSha, this.now());
    return Number(info.lastInsertRowid);
  }

  pendingPrompts(): PendingPrompt[] {
    return (this.db.prepare("SELECT * FROM prompts WHERE processed = 0 ORDER BY id").all() as Row[]).map((r) => ({
      id: Number(r.id),
      sessionId: String(r.session_id),
      prompt: String(r.prompt),
      checkpointSha: String(r.checkpoint_sha),
    }));
  }

  /** Every captured prompt, oldest first: what you asked your agent. */
  allPrompts(): (PendingPrompt & { createdAt: string })[] {
    return (this.db.prepare("SELECT * FROM prompts ORDER BY id").all() as Row[]).map((r) => ({
      id: Number(r.id),
      sessionId: String(r.session_id),
      prompt: String(r.prompt),
      checkpointSha: String(r.checkpoint_sha),
      createdAt: String(r.created_at),
    }));
  }

  /** Claim a prompt for processing. Returns false if another process got it first. */
  claimPrompt(id: number): boolean {
    return this.db.prepare("UPDATE prompts SET processed = 1 WHERE id = ? AND processed = 0").run(id).changes > 0;
  }

  // Verdicts

  addVerdict(beliefId: number, baselineSha: string, currentSha: string, verdict: Verdict, source = "judge"): void {
    this.db
      .prepare(
        "INSERT INTO verdicts (belief_id, baseline_sha, current_sha, verdict, source, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(beliefId, baselineSha, currentSha, JSON.stringify(verdict), source, this.now());
  }

  /** A verdict already given for this exact belief and pair of snapshots, so checks are cached. */
  cachedVerdict(beliefId: number, baselineSha: string, currentSha: string): { verdict: Verdict; source: string } | undefined {
    const row = this.db
      .prepare(
        "SELECT verdict, source FROM verdicts WHERE belief_id = ? AND baseline_sha = ? AND current_sha = ? ORDER BY id DESC LIMIT 1",
      )
      .get(beliefId, baselineSha, currentSha) as Row | undefined;
    return row ? { verdict: JSON.parse(String(row.verdict)) as Verdict, source: String(row.source) } : undefined;
  }

  /** The newest verdict per belief against the current baseline. */
  latestVerdicts(baselineSha: string): StoredVerdict[] {
    const rows = this.db
      .prepare(
        `SELECT v.* FROM verdicts v
         JOIN (SELECT belief_id, MAX(id) AS id FROM verdicts WHERE baseline_sha = ? AND id > ? GROUP BY belief_id) last
           ON last.id = v.id`,
      )
      .all(baselineSha, Number(this.meta("verdict_floor") ?? 0)) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      beliefId: Number(r.belief_id),
      baselineSha: String(r.baseline_sha),
      currentSha: String(r.current_sha),
      verdict: JSON.parse(String(r.verdict)) as Verdict,
      source: String(r.source),
      createdAt: String(r.created_at),
    }));
  }

  // Probes

  addProbe(p: Omit<StoredProbe, "id" | "createdAt">): StoredProbe {
    const info = this.db
      .prepare(
        `INSERT INTO probes (belief_id, baseline_sha, current_sha, path, code, checks, outcome, before_run, after_run, attempts, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.beliefId,
        p.baselineSha,
        p.currentSha,
        p.path,
        p.code,
        p.checks,
        p.outcome,
        p.before ? JSON.stringify(p.before) : null,
        p.after ? JSON.stringify(p.after) : null,
        p.attempts,
        p.error ?? null,
        this.now(),
      );
    return this.probe(Number(info.lastInsertRowid))!;
  }

  probe(id: number): StoredProbe | undefined {
    const row = this.db.prepare("SELECT * FROM probes WHERE id = ?").get(id) as Row | undefined;
    return row ? toProbe(row) : undefined;
  }

  /** The probe already run for this belief and pair of snapshots, so re-checks don't write a new one. */
  cachedProbe(beliefId: number, baselineSha: string, currentSha: string): StoredProbe | undefined {
    const row = this.db
      .prepare("SELECT * FROM probes WHERE belief_id = ? AND baseline_sha = ? AND current_sha = ? ORDER BY id DESC LIMIT 1")
      .get(beliefId, baselineSha, currentSha) as Row | undefined;
    return row ? toProbe(row) : undefined;
  }

  /** The newest usable probe for a belief: one that passed on its checkpoint. */
  latestProbe(beliefId: number): StoredProbe | undefined {
    const row = this.db
      .prepare("SELECT * FROM probes WHERE belief_id = ? AND outcome IN ('proven', 'not_reproduced') ORDER BY id DESC LIMIT 1")
      .get(beliefId) as Row | undefined;
    return row ? toProbe(row) : undefined;
  }

  /** Record a later run of a stored probe (for example after a fix). */
  updateProbeAfter(id: number, currentSha: string, after: ProbeRun): void {
    this.db
      .prepare("UPDATE probes SET current_sha = ?, after_run = ?, outcome = ? WHERE id = ?")
      .run(currentSha, JSON.stringify(after), after.passed ? "not_reproduced" : "proven", id);
  }

  /** Every verdict ever given, oldest first: the history behind each belief. */
  allVerdicts(): StoredVerdict[] {
    return (this.db.prepare("SELECT * FROM verdicts ORDER BY id").all() as Row[]).map((r) => ({
      id: Number(r.id),
      beliefId: Number(r.belief_id),
      baselineSha: String(r.baseline_sha),
      currentSha: String(r.current_sha),
      verdict: JSON.parse(String(r.verdict)) as Verdict,
      source: String(r.source),
      createdAt: String(r.created_at),
    }));
  }

  /** Every probe ever written, oldest first. */
  allProbes(): StoredProbe[] {
    return (this.db.prepare("SELECT * FROM probes ORDER BY id").all() as Row[]).map(toProbe);
  }

  /** Every checkpoint, oldest first. */
  checkpoints(): Checkpoint[] {
    return (this.db.prepare("SELECT * FROM checkpoints ORDER BY id").all() as Row[]).map((r) => ({
      id: Number(r.id),
      sha: String(r.sha),
      reason: String(r.reason),
      createdAt: String(r.created_at),
    }));
  }

  // Events

  addEvent(e: Omit<StoredEvent, "id" | "createdAt">): void {
    this.db
      .prepare("INSERT INTO events (kind, belief_id, sha, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(e.kind, e.beliefId ?? null, e.sha ?? null, e.title, e.detail ?? null, this.now());
  }

  events(): StoredEvent[] {
    return (this.db.prepare("SELECT * FROM events ORDER BY id").all() as Row[]).map((r) => ({
      id: Number(r.id),
      kind: r.kind as StoredEvent["kind"],
      beliefId: r.belief_id === null ? undefined : Number(r.belief_id),
      sha: r.sha === null ? undefined : String(r.sha),
      title: String(r.title),
      detail: r.detail === null ? undefined : String(r.detail),
      createdAt: String(r.created_at),
    }));
  }

  // Meta

  meta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
    return row ? String(row.value) : undefined;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?").run(
      key,
      value,
      value,
    );
  }
}
