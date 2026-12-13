// The shapes `bd dashboard` returns (see packages/cli/src/server.ts).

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
