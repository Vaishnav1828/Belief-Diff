import {
  BeliefStore,
  cardItems,
  failureLine,
  git,
  storedResults,
  type BeliefResult,
  type Provider,
  type StoredProbe,
} from "@belief-diff/core";
import { label, probeLine } from "./card.js";
import { providerFor } from "./config.js";

/**
 * The card as JSON: what the dashboard's /api/state and `bd card --json`
 * return, and what the VS Code extension reads. One shape for every view.
 */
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

export interface FixRun {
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

/** Build the card from the store. `checking` and `fixRun` belong to a running dashboard, so they start empty here. */
export async function cardState(root: string, provider?: Provider): Promise<CardJson> {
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
          const p = provider ?? providerFor(root);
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
      checking: false,
    };
  } finally {
    store.close();
  }
}
