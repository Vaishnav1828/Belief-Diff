import type { BeliefKind, BeliefStatus } from "./belief.js";
import type { FileChange } from "./diff.js";
import { changedFiles, readAt, snapshot, type ChangedFile } from "./git.js";
import { judgeBelief, type Verdict } from "./judge.js";
import { findLeads, leadsFor, probeWorthy, type Lead } from "./leads.js";
import { PROBE_KINDS, ProbeSandbox, proveBelief, type ProbeSettings } from "./probe.js";
import { getProvider } from "./provider.js";
import type { Provider } from "./providers/types.js";
import type { BeliefStore, StoredBelief, StoredProbe } from "./store.js";

/** Beliefs that can break from a change anywhere, not just in their anchor files. */
const GLOBAL_KINDS: BeliefKind[] = ["access", "dependency", "data"];

/** Keep judge prompts a sensible size. */
const MAX_DIFF_CHARS = 80_000;
const MAX_CONTEXT_FILES = 3;
const MAX_CONTEXT_CHARS = 20_000;

/** Who settled the verdict: a static check, the model judge, or a probe test that proved it. */
export type CheckSource = "static" | "judge" | "probe";

export interface BeliefResult {
  belief: StoredBelief;
  /** Missing when the belief was skipped (not related to the change, or over the per-check limit). */
  verdict?: Verdict;
  source?: CheckSource;
  /** The verdict came from an earlier check of the same code, with no new model calls. */
  cached?: boolean;
  /** The probe test written for this belief, if one was. */
  probe?: StoredProbe;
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
  /** Write and run probe tests for access and behaviour beliefs the judge says broke. On by default. */
  probes?: boolean;
  /** Most probes written in one check. Each takes one or two model calls. */
  maxProbes?: number;
  probeSettings?: ProbeSettings;
  /** Check these belief ids again even if this code was checked before (new model calls). */
  recheck?: number[];
  /** Called as each belief finishes, for progress output. */
  onResult?: (r: BeliefResult) => void;
  /** Called before slow steps, for progress output. */
  onProgress?: (message: string) => void;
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
  const maxProbes = opts.probes === false ? 0 : (opts.maxProbes ?? 3);
  let judged = 0;
  let probed = 0;
  let sandbox: ProbeSandbox | undefined;
  /** undefined: not tried yet; null: loaded (or nothing to load); a string: why it failed. */
  let warmUp: string | null | undefined;
  // Pattern-scan the whole change once for spots where beliefs usually break (no model).
  const leads = findLeads(await buildChanges(cwd, baseline, current, changed));

  const beliefs = store
    .activeBeliefs()
    .sort((a, b) => CRITICALITY_ORDER[a.criticality] - CRITICALITY_ORDER[b.criticality] || a.id - b.id);

  const results: BeliefResult[] = [];
  const finish = (r: BeliefResult) => {
    if (r.verdict) {
      store.setStatus(r.belief.id, r.verdict.verdict, current);
      if (!r.cached) store.addVerdict(r.belief.id, baseline, current, r.verdict, r.source);
    }
    results.push(r);
    opts.onResult?.(r);
  };

  try {
    for (const belief of beliefs) {
      const { relevant, files } = triage(belief, changed);
      if (!relevant) {
        finish({ belief, skipped: "not touched by the change" });
        continue;
      }
      const cached = opts.recheck?.includes(belief.id) ? undefined : store.cachedVerdict(belief.id, baseline, current);
      if (cached) {
        finish({
          belief,
          verdict: cached.verdict,
          source: cached.source as CheckSource,
          cached: true,
          probe: store.cachedProbe(belief.id, baseline, current),
        });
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
      const provider = opts.provider ?? getProvider();
      // Load a local model once, up front: the first call shows progress
      // instead of sitting silent, and if the model can't be reached every
      // belief reports that one error without trying again.
      if (warmUp === undefined) {
        warmUp = null;
        if (provider.warmUp) {
          opts.onProgress?.(`  loading ${provider.modelFor("judge")}...`);
          try {
            await provider.warmUp("judge");
          } catch (err) {
            warmUp = (err as Error).message;
          }
        }
      }
      if (warmUp) {
        finish({ belief, error: warmUp });
        continue;
      }
      let verdict: Verdict;
      const changes = await buildChanges(cwd, baseline, current, files);
      const context = await buildContext(cwd, current, belief, changedPaths);
      const beliefLeads = leadsFor(belief, leads).filter((l) => files.some((f) => f.path === l.file));
      const strongLead = beliefLeads.find(probeWorthy);
      const canProbe = PROBE_KINDS.includes(belief.kind);

      // Small local models are slow (minutes a call on a laptop), so a strong
      // lead goes straight to a probe test: if it proves the break, the judge
      // call is skipped. If not, the judge decides as usual.
      let leadProbe: StoredProbe | undefined;
      if (provider.smallModel && strongLead && canProbe && probed < maxProbes) {
        probed++;
        opts.onProgress?.(`  #${belief.id} ${strongLead.file} has a ${strongLead.kind} lead: writing a probe test first...`);
        const claim = leadVerdict(strongLead);
        sandbox ??= new ProbeSandbox(cwd);
        const result = await proveBelief(
          cwd,
          { belief, verdict: claim, baseline, current, changes, context, outline: strongLead.outline },
          { provider, settings: opts.probeSettings, sandbox },
        );
        leadProbe = store.addProbe({ beliefId: belief.id, baselineSha: baseline, currentSha: current, ...result });
        if (result.outcome === "proven") {
          finish({ belief, verdict: { ...claim, verdict: "broken" }, source: "probe", probe: leadProbe });
          continue;
        }
      }

      try {
        verdict = await judgeBelief(
          { belief: { text: belief.text, kind: belief.kind }, changes, context, leads: beliefLeads },
          { provider },
        );
      } catch (err) {
        finish({ belief, error: (err as Error).message });
        continue;
      }
      const judgeFlagged = verdict.verdict === "broken" || verdict.verdict === "weakened";
      if (leadProbe) {
        // The lead's probe already ran and didn't prove it; don't spend another.
        finish({ belief, verdict, source: "judge", probe: judgeFlagged ? leadProbe : undefined });
        continue;
      }
      // A strong lead gets a probe even when the judge says it holds: a test
      // that passes before and fails after is proof either way, and small
      // models miss leaks like a cache keyed without the user.
      const lead = judgeFlagged ? undefined : strongLead;
      // Weakened because a value now comes from the environment: a test runs at
      // the default, where the belief still holds, so a probe can't show it.
      const settingOnly = verdict.verdict === "weakened" && beliefLeads.some((l) => l.kind === "env-config");
      const wantsProbe = (judgeFlagged || lead !== undefined) && !settingOnly && canProbe && probed < maxProbes;
      if (!wantsProbe) {
        finish({ belief, verdict, source: "judge" });
        continue;
      }
      probed++;
      opts.onProgress?.(
        lead
          ? `  #${belief.id} the judge says it holds, but ${lead.file} has a ${lead.kind} lead: writing a probe test to check...`
          : `  #${belief.id} writing a probe test and running it before and after...`,
      );
      const probeVerdict = lead ? leadVerdict(lead) : verdict;
      sandbox ??= new ProbeSandbox(cwd);
      const result = await proveBelief(
        cwd,
        { belief, verdict: probeVerdict, baseline, current, changes, context, outline: lead?.outline },
        { provider, settings: opts.probeSettings, sandbox },
      );
      const probe = store.addProbe({ beliefId: belief.id, baselineSha: baseline, currentSha: current, ...result });
      if (result.outcome === "proven") {
        finish({ belief, verdict: { ...probeVerdict, verdict: "broken" }, source: "probe", probe });
      } else if (lead) {
        // The lead didn't reproduce, so the judge's "holds" stands.
        finish({ belief, verdict, source: "judge" });
      } else {
        finish({ belief, verdict, source: "judge", probe });
      }
    }
  } finally {
    await sandbox?.dispose();
  }
  const bad = results.filter((r) => r.verdict && (r.verdict.verdict === "broken" || r.verdict.verdict === "weakened"));
  const proven = results.filter((r) => r.source === "probe" && r.verdict?.verdict === "broken").length;
  store.addEvent({
    kind: "check",
    sha: current,
    title:
      bad.length === 0
        ? `Checked ${results.length} beliefs: all hold`
        : `Checked ${results.length} beliefs: ${bad.length} broke or weakened`,
    detail: JSON.stringify({
      changed: changed.length,
      judged,
      broken: bad.map((r) => r.belief.id),
      proven,
    }),
  });
  return { baseline, current, changed, results };
}

/** What a lead claims, in verdict form, for the probe writer (and the card, if the probe proves it). */
function leadVerdict(lead: Lead): Verdict {
  return {
    held_before: true,
    verdict: "broken",
    confidence: "medium",
    evidence: [lead.evidence],
    reason: lead.summary,
    counterexample: lead.scenario,
  };
}

/** Beliefs that belong on the card: broken first, then weakened; high criticality first within each. */
export function cardItems(results: BeliefResult[]): BeliefResult[] {
  const rank = (r: BeliefResult) =>
    (r.verdict?.verdict === "broken" ? 0 : 2) + CRITICALITY_ORDER[r.belief.criticality];
  return results
    .filter((r) => r.verdict && (r.verdict.verdict === "broken" || r.verdict.verdict === "weakened"))
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * The last check's results, rebuilt from the store with no model calls: the
 * newest verdict per belief against the current baseline, with its probe.
 */
export function storedResults(store: BeliefStore): { baseline: string; current?: string; results: BeliefResult[] } {
  const baseline = store.baseline();
  if (!baseline) throw new Error("No baseline checkpoint yet. Run `bd init` first.");
  const verdicts = new Map(store.latestVerdicts(baseline).map((v) => [v.beliefId, v]));
  const latest = [...verdicts.values()].sort((a, b) => b.id - a.id)[0];
  const results: BeliefResult[] = store.activeBeliefs().map((belief) => {
    const v = verdicts.get(belief.id);
    if (!v) return { belief, skipped: "not touched by the change" };
    const last = store.latestProbe(belief.id);
    const probe = store.cachedProbe(belief.id, baseline, v.currentSha) ?? (last?.baselineSha === baseline ? last : undefined);
    return { belief, verdict: v.verdict, source: v.source as CheckSource, cached: true, probe };
  });
  return { baseline, current: latest?.currentSha, results };
}
