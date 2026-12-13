import { cardItems, failureLine, type BeliefResult, type StoredBelief, type Verdict } from "@belief-diff/core";

export interface CardInput {
  baseline: string;
  changedCount: number;
  results: BeliefResult[];
  totalBeliefs: number;
}

/**
 * How sure we are. "Proven" means a probe test passed on the checkpoint and
 * fails now; "likely" means only the model said so; a static check is certain.
 */
export function label(r: BeliefResult): string {
  const v = r.verdict!.verdict.toUpperCase();
  if (r.source === "probe") return `PROVEN ${v}`;
  return r.source === "static" ? v : `LIKELY ${v}`;
}

export function probeLine(r: BeliefResult): string | undefined {
  const p = r.probe;
  if (!p) return undefined;
  switch (p.outcome) {
    case "proven": {
      const why = p.after ? failureLine(p.after.output) : undefined;
      return `Probe test passed on the checkpoint and fails now${why ? `: ${why}` : "."}`;
    }
    case "not_reproduced":
      return r.verdict?.verdict === "holds"
        ? "Probe test passes on the code now."
        : "A probe test passed on the new code too, so this isn't confirmed.";
    case "invalid":
      return "The probe test failed on the checkpoint too, so it was thrown away.";
    case "error":
      return `Couldn't run a probe test (${p.error ?? "unknown error"}).`;
  }
}

function evidenceLine(v: Verdict): string | undefined {
  const e = v.evidence.find((x) => x.side === "after") ?? v.evidence[0];
  return e ? `${e.file}:${e.line}  ${e.snippet.trim().slice(0, 100)}` : undefined;
}

/** One-line headline, used by the SessionStart summary and at the top of the card. */
export function headline(items: number, total: number): string {
  if (items === 0) return `All ${total} of your beliefs still hold.`;
  return `${items} of your ${total} beliefs ${items === 1 ? "broke" : "broke or weakened"}.`;
}

export function renderCard(input: CardInput): string {
  const items = cardItems(input.results);
  const lines: string[] = [];
  lines.push(
    `Belief Diff: ${headline(items.length, input.totalBeliefs)} (${input.changedCount} files changed since checkpoint ${input.baseline.slice(0, 7)})`,
    "",
  );
  for (const r of items) {
    const b = r.belief;
    const v = r.verdict!;
    lines.push(`  ${label(r).padEnd(16)} #${b.id} ${b.text}   [${b.kind}, ${b.criticality}]`);
    lines.push(`  ${"".padEnd(16)} ${v.reason}`);
    const ev = evidenceLine(v);
    if (ev) lines.push(`  ${"".padEnd(16)} ${ev}`);
    if (v.counterexample) lines.push(`  ${"".padEnd(16)} Example: ${v.counterexample}`);
    const probe = probeLine(r);
    if (probe) lines.push(`  ${"".padEnd(16)} ${probe}`);
    lines.push("");
  }
  const holds = input.results.filter((r) => r.verdict?.verdict === "holds").length;
  const untouched = input.results.filter((r) => r.skipped === "not touched by the change").length;
  const other = input.results.filter(
    (r) => (r.skipped && r.skipped !== "not touched by the change") || r.error || r.verdict?.verdict === "unknown",
  );
  lines.push(`  ${holds} checked and still hold, ${untouched} not touched by the change.`);
  for (const r of other) {
    lines.push(`  Not decided: #${r.belief.id} ${r.belief.text} (${r.error ?? r.skipped ?? "the model couldn't tell"})`);
  }
  if (items.length > 0) {
    lines.push(
      "",
      "  bd fix <id>      write a repair prompt for your agent (--run starts Claude Code on it)",
      "  bd probe <id>    run the belief's probe test on the code as it is now",
      "  bd pin <id>      save the probe as a real test in your repo",
      "  bd accept <id>   you no longer hold this belief: remove it",
      "  bd ack           close the card: what you know now becomes the new checkpoint",
      "  bd dashboard     see the card in your browser",
    );
  }
  return lines.join("\n");
}

export function renderList(beliefs: StoredBelief[]): string {
  if (beliefs.length === 0) return 'No beliefs yet. Add one with: bd pin "students can only see their own orders"';
  const rows = beliefs.map((b) => {
    const status = b.muted ? "muted" : b.status;
    const anchors = b.anchors.map((a) => (a.symbol ? `${a.file}#${a.symbol}` : a.file)).join(", ");
    return `  #${String(b.id).padEnd(3)} ${status.padEnd(9)} ${b.kind.padEnd(10)} ${b.sourceType.padEnd(7)} ${b.text}${anchors ? `\n  ${"".padEnd(33)}anchors: ${anchors}` : ""}`;
  });
  return [`  ${"id".padEnd(4)} ${"status".padEnd(9)} ${"kind".padEnd(10)} ${"source".padEnd(7)} belief`, ...rows].join("\n");
}
