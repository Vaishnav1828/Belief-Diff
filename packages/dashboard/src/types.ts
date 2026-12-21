// The shapes `bd dashboard` returns (see packages/cli/src/state.ts and project.ts).

export interface Evidence {
  file: string;
  side: "before" | "after";
  line: number;
  snippet: string;
}

export interface Verdict {
  held_before: boolean;
  verdict: "holds" | "broken" | "weakened" | "unknown";
  confidence: "low" | "medium" | "high";
  evidence: Evidence[];
  reason: string;
  counterexample: string | null;
}

export interface ProbeRun {
  passed: boolean;
  output: string;
  timedOut: boolean;
}

export interface Probe {
  id: number;
  baselineSha: string;
  currentSha: string;
  path: string;
  code: string;
  checks: string;
  outcome: "proven" | "not_reproduced" | "invalid" | "error";
  before?: ProbeRun;
  after?: ProbeRun;
  attempts: number;
  error?: string;
  summary?: string;
  /** The line of the test output that says what failed. */
  failure?: string;
}

export interface Item {
  id: number;
  text: string;
  kind: string;
  criticality: "high" | "normal";
  sourceType: "pin" | "prompt" | "comment";
  sourceRef: string;
  label?: string;
  verdict?: Verdict;
  source?: "static" | "judge" | "probe";
  probe?: Probe;
  note?: string;
}

export interface FixRun {
  beliefId: number;
  running: boolean;
  exitCode?: number;
  output: string;
  prompt: string;
  promptPath: string;
}

export interface CardState {
  root: string;
  baseline: string;
  current?: string;
  provider: string;
  changedFiles: string[];
  totalBeliefs: number;
  items: Item[];
  fixed: Item[];
  holds: number;
  untouched: number;
  undecided: Item[];
  checking: boolean;
  fixRun?: FixRun;
}

// The website: one project's full data (see packages/cli/src/project.ts).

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
  spark: number[];
  kinds: Record<string, number>;
}

export interface ProjectsIndex {
  live: boolean;
  home?: string;
  exportedAt?: string;
  projects: ProjectSummary[];
}

export interface HistoryEntry {
  at: string;
  verdict: Verdict["verdict"];
  confidence: Verdict["confidence"];
  source: string;
  reason: string;
  baselineSha: string;
  currentSha: string;
  evidence: Evidence[];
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
  probes: (Probe & { beliefId: number; createdAt: string })[];
}

export interface DiffLine {
  t: "+" | "-" | " ";
  a?: number;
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
  side: "idea" | "code";
  kind: string;
  tone: "bad" | "warn" | "good" | "info";
  title: string;
  detail?: string;
  beliefId?: number;
  sha?: string;
}

export interface ProjectJson extends ProjectSummary {
  card: CardState;
  beliefList: BeliefJson[];
  accepted: { id: number; text: string; at: string }[];
  commitList: CommitJson[];
  checkpoints: CheckpointJson[];
  changes: { from: string; to?: string; files: FileDiff[] };
  prompts: { id: number; prompt: string; createdAt: string; checkpointSha: string }[];
  timeline: TimelineEvent[];
  generatedAt: string;
}
