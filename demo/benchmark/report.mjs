// Scores a benchmark run (demo/benchmark/results/<folder>/results.json) and
// renders its report. Shared by run.mjs, overnight.mjs and fill-readme.mjs.

/** The numbers the README and the report use. */
export function summarize(done) {
  const rows = done.cases;
  const breaks = rows.filter((r) => r.kind === "break");
  const harmless = rows.filter((r) => r.kind === "harmless");
  return {
    provider: done.provider,
    cases: rows.length,
    breaks: breaks.length,
    harmless: harmless.length,
    caught: breaks.filter((r) => r.caught).length,
    proven: breaks.filter((r) => r.proven).length,
    quietHarmless: harmless.filter((r) => r.falseAlarms.length === 0).length,
    falseCases: rows.filter((r) => r.falseAlarms.length > 0).length,
    falseTotal: rows.reduce((n, r) => n + r.falseAlarms.length, 0),
    // A PROVEN label on a belief that still held would be the worst kind of false alarm.
    wrongProofs: rows.reduce((n, r) => n + r.falseAlarms.filter((id) => r.beliefs[id].source === "probe").length, 0),
    unconfirmed: rows.reduce((n, r) => n + r.falseAlarms.filter((id) => r.beliefs[id].probe === "not_reproduced").length, 0),
    calls: rows.reduce((n, r) => n + r.calls, 0),
    seconds: rows.reduce((n, r) => n + (r.seconds ?? 0), 0),
    errors: rows.reduce((n, r) => n + r.errors.length, 0),
  };
}

export function renderReport(done, beliefs, totalCases) {
  // Pairs together (b01, h01, b02, ...), whatever order a resumed run finished them in.
  const rows = [...done.cases].sort((a, b) => a.id.slice(1).localeCompare(b.id.slice(1)) || a.id.localeCompare(b.id));
  const s = summarize(done);
  const lines = [
    `# Belief Diff benchmark`,
    "",
    `Model: ${done.provider}. ${rows.length} of ${totalCases} cases run, ${s.calls} model calls, ${Math.round(s.seconds / 60)} minutes.`,
    "",
    `| Measure | Result |`,
    `|---|---|`,
    `| Breaks caught (broken or weakened) | **${s.caught} of ${s.breaks}** |`,
    `| Breaks proven by a probe test | ${s.proven} of ${s.breaks} |`,
    `| Harmless changes with no alarm at all | ${s.quietHarmless} of ${s.harmless} |`,
    `| False alarms (a belief that still held, flagged) | ${s.falseTotal}, in ${s.falseCases} of ${rows.length} cases |`,
    `| ...of which a probe test passed on the new code (shown as unconfirmed) | ${s.unconfirmed} |`,
    `| PROVEN labels on a belief that still held | ${s.wrongProofs} |`,
    "",
    "## Cases",
    "",
    "| Case | Kind | Belief | Change | Result | False alarms | Calls |",
    "|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.kind} | ${r.belief} | ${r.title} | ${r.kind === "break" ? (r.proven ? "proven" : r.caught ? "caught" : "missed") : r.falseAlarms.length ? "alarm" : "quiet"} | ${r.falseAlarms.join(", ") || "-"} | ${r.calls} |`,
    ),
    "",
    "Beliefs:",
    "",
    ...beliefs.map((b) => `- ${b.id}: ${b.text}`),
  ];
  const errors = rows.flatMap((r) => r.errors.map((e) => `- ${r.id} ${e}`));
  if (errors.length) lines.push("", "Errors:", "", ...errors);
  return lines.join("\n") + "\n";
}

/** "ollama/qwen2.5-coder:7b" -> "Qwen2.5-Coder 7B (local, Ollama)". */
export function modelLabel(provider) {
  const [name, model = ""] = String(provider).split("/");
  const known = {
    "qwen2.5-coder:7b": "Qwen2.5-Coder 7B",
    "qwen2.5:7b": "Qwen2.5 7B Instruct",
    "qwen2.5-coder:14b": "Qwen2.5-Coder 14B",
    "qwen3-coder:30b": "Qwen3-Coder 30B",
    "gemini-3.8-flash": "Gemini 3.8 Flash",
    "gemini-4-hydrogen": "Gemini 4 Hydrogen",
    "claude-opus-5-5": "Claude Opus 5.5",
  };
  const label = known[model] ?? model;
  return name === "ollama" ? `${label} (local, Ollama)` : label;
}
