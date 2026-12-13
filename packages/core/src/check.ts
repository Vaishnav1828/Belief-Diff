import type { BeliefKind, BeliefStatus } from "./belief.js";
import type { FileChange } from "./diff.js";
import { changedFiles, readAt, snapshot, type ChangedFile } from "./git.js";
import { judgeBelief, type Verdict } from "./judge.js";
import { getProvider } from "./provider.js";
import type { Provider } from "./providers/types.js";
import type { BeliefStore, StoredBelief } from "./store.js";

/** Beliefs that can break from a change anywhere, not just in their anchor files. */
const GLOBAL_KINDS: BeliefKind[] = ["access", "dependency", "data"];

/** Keep judge prompts a sensible size. */
const MAX_DIFF_CHARS = 80_000;
const MAX_CONTEXT_FILES = 3;
const MAX_CONTEXT_CHARS = 20_000;

export type CheckSource = "static" | "judge" | "cache";

export interface BeliefResult {
  belief: StoredBelief;
  /** Missing when the belief was skipped (not related to the change, or over the per-check limit). */
  verdict?: Verdict;
  source?: CheckSource;
  skipped?: string;
  error?: string;
}

export interface CheckResult {
  baseline: string;
  current: string;
  changed: ChangedFile[];
  results: BeliefResult[];
}

export interface CheckOptions {
  provider?: Provider;
  /** Most beliefs sent to the model in one check, highest criticality first. Free-tier keys have small daily quotas. */
  maxJudged?: number;
  /** Called as each belief finishes, for progress output. */
  onResult?: (r: BeliefResult) => void;
}

function touches(belief: StoredBelief, changed: ChangedFile[]): ChangedFile[] {
  const files = new Set(belief.anchors.map((a) => a.file));
  return changed.filter((c) => files.has(c.path) || (c.oldPath !== undefined && files.has(c.oldPath)));
}

/** Step 1 of the ladder: is this belief worth checking against this change? */
export function triage(belief: StoredBelief, changed: ChangedFile[]): { relevant: boolean; files: ChangedFile[] } {
  if (changed.length === 0) return { relevant: false, files: [] };
  const hits = touches(belief, changed);
  if (hits.length > 0) return { relevant: true, files: GLOBAL_KINDS.includes(belief.kind) ? changed : hits };
  if (GLOBAL_KINDS.includes(belief.kind) || belief.anchors.length === 0) return { relevant: true, files: changed };
  return { relevant: false, files: [] };
}

/**
 * Step 2: settle location beliefs without a model. The belief broke if its
 * file was deleted or renamed, or a named symbol no longer appears in it.
 */
export async function staticCheck(
  cwd: string,
  belief: StoredBelief,
  changed: ChangedFile[],
  current: string,
): Promise<Verdict | undefined> {
  if (belief.kind !== "location" || belief.anchors.length === 0) return undefined;
  for (const anchor of belief.anchors) {
    const change = changed.find((c) => c.path === anchor.file || c.oldPath === anchor.file);
    if (change?.status === "deleted" || (change?.status === "renamed" && change.oldPath === anchor.file)) {
      const what = change.status === "deleted" ? "was deleted" : `was moved to ${change.path}`;
      return {
        held_before: true,
        verdict: "broken",
        confidence: "high",
        evidence: [],
        reason: `${anchor.file} ${what}.`,
        counterexample: null,
      };
    }
    if (anchor.symbol) {
      const content = await readAt(cwd, current, anchor.file);
      if (content !== null && !new RegExp(`\\b${anchor.symbol.replace(/[$]/g, "\\$")}\\b`).test(content)) {
        return {
          held_before: true,
          verdict: "broken",
          confidence: "high",
          evidence: [],
          reason: `${anchor.symbol} no longer appears in ${anchor.file}.`,
          counterexample: null,
        };
      }
    }
  }
  return {
    held_before: true,
    verdict: "holds",
    confidence: "high",
    evidence: [],
    reason: "The anchored files and symbols are still in place.",
    counterexample: null,
  };
}

async function buildChanges(cwd: string, baseline: string, current: string, files: ChangedFile[]): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  let total = 0;
  for (const f of files) {
    const before = await readAt(cwd, baseline, f.oldPath ?? f.path);
    const after = await readAt(cwd, current, f.path);
    const size = (before?.length ?? 0) + (after?.length ?? 0);
    if (total + size > MAX_DIFF_CHARS && changes.length > 0) continue;
    total += size;
    changes.push({ path: f.path, before, after });
  }
  return changes;
}

async function buildContext(cwd: string, current: string, belief: StoredBelief, changedPaths: Set<string>) {
  const context: { path: string; content: string }[] = [];
  let total = 0;
  for (const file of new Set(belief.anchors.map((a) => a.file))) {
    if (changedPaths.has(file) || context.length >= MAX_CONTEXT_FILES) continue;
    const content = await readAt(cwd, current, file);
    if (content === null || total + content.length > MAX_CONTEXT_CHARS) continue;
    total += content.length;
    context.push({ path: file, content });
  }
  return context;
}

const CRITICALITY_ORDER = { high: 0, normal: 1 } as const;

/**
 * Run the verification ladder: snapshot the working tree, diff it against
 * the baseline, triage each active belief, settle what can be settled
 * statically, and send the rest to the judge. Verdicts are stored and cached
 * per (belief, baseline, current) so a re-check of the same code is free.
 */
export async function runCheck(cwd: string, store: BeliefStore, opts: CheckOptions = {}): Promise<CheckResult> {
  const baseline = store.baseline();
  if (!baseline) throw new Error("No baseline checkpoint yet. Run `bd init` first.");
  const current = await snapshot(cwd, "current");
  const changed = await changedFiles(cwd, baseline, current);
  const changedPaths = new Set(changed.map((c) => c.path));
  const maxJudged = opts.maxJudged ?? 10;
  let judged = 0;

  const beliefs = store
    .activeBeliefs()
    .sort((a, b) => CRITICALITY_ORDER[a.criticality] - CRITICALITY_ORDER[b.criticality] || a.id - b.id);

  const results: BeliefResult[] = [];
  const finish = (r: BeliefResult, status?: BeliefStatus) => {
    if (r.verdict) {
      store.setStatus(r.belief.id, status ?? r.verdict.verdict, current);
      if (r.source !== "cache") store.addVerdict(r.belief.id, baseline, current, r.verdict, r.source);
    }
    results.push(r);
    opts.onResult?.(r);
  };

  for (const belief of beliefs) {
    const { relevant, files } = triage(belief, changed);
    if (!relevant) {
      finish({ belief, skipped: "not touched by the change" });
      continue;
    }
    const cached = store.cachedVerdict(belief.id, baseline, current);
    if (cached) {
      finish({ belief, verdict: cached, source: "cache" });
      continue;
    }
    const fromStatic = await staticCheck(cwd, belief, changed, current);
    if (fromStatic) {
      finish({ belief, verdict: fromStatic, source: "static" });
      continue;
    }
    if (judged >= maxJudged) {
      finish({ belief, skipped: `over the limit of ${maxJudged} model checks per run` });
      continue;
    }
    judged++;
    try {
      const verdict = await judgeBelief(
        {
          belief: { text: belief.text, kind: belief.kind },
          changes: await buildChanges(cwd, baseline, current, files),
          context: await buildContext(cwd, current, belief, changedPaths),
        },
        { provider: opts.provider ?? getProvider() },
      );
      finish({ belief, verdict, source: "judge" });
    } catch (err) {
      finish({ belief, error: (err as Error).message });
    }
  }
  return { baseline, current, changed, results };
}

/** Beliefs that belong on the card: broken first, then weakened; high criticality first within each. */
export function cardItems(results: BeliefResult[]): BeliefResult[] {
  const rank = (r: BeliefResult) =>
    (r.verdict?.verdict === "broken" ? 0 : 2) + CRITICALITY_ORDER[r.belief.criticality];
  return results
    .filter((r) => r.verdict && (r.verdict.verdict === "broken" || r.verdict.verdict === "weakened"))
    .sort((a, b) => rank(a) - rank(b));
}
