/**
 * Pure logic for the VS Code extension: no `vscode` import here, so it runs
 * under plain vitest. The card shape mirrors `bd card --json`
 * (packages/cli/src/state.ts); only the fields the editor uses are listed.
 */

export interface Evidence {
  file: string;
  side: "before" | "after";
  line: number;
  snippet: string;
}

export interface CardItem {
  id: number;
  text: string;
  kind: string;
  criticality: string;
  sourceType?: string;
  sourceRef?: string;
  label?: string;
  verdict?: {
    verdict: "holds" | "weakened" | "broken" | "unknown";
    reason: string;
    evidence: Evidence[];
    counterexample?: string | null;
  };
  source?: string;
  probe?: {
    path: string;
    outcome: string;
    summary?: string;
    failure?: string;
    code?: string;
    baselineSha?: string;
    currentSha?: string;
    before?: { passed: boolean; output: string };
    after?: { passed: boolean; output: string };
  };
  note?: string;
}

export interface Card {
  root: string;
  baseline: string;
  current?: string;
  provider: string;
  changedFiles: string[];
  totalBeliefs: number;
  items: CardItem[];
  fixed: CardItem[];
  holds: number;
  untouched: number;
  undecided: CardItem[];
}

export type Severity = "error" | "warning" | "info";

/** Broken beliefs are errors; weakened or model-only ("LIKELY ...") ones are warnings. */
export function severityOf(item: CardItem): Severity {
  const v = item.verdict?.verdict;
  if (v === "broken" && !(item.label ?? "").startsWith("LIKELY")) return "error";
  if (v === "broken" || v === "weakened") return "warning";
  return "info";
}

/** Where to point in the editor: after-side evidence lines (the code as it is now). */
export function locationsOf(item: CardItem): { file: string; line: number; snippet: string }[] {
  const ev = item.verdict?.evidence ?? [];
  const after = ev.filter((e) => e.side === "after" && e.file && e.line > 0);
  const seen = new Set<string>();
  return after
    .map((e) => ({ file: e.file.replace(/\\/g, "/").replace(/^\.\//, ""), line: e.line, snippet: e.snippet }))
    .filter((e) => {
      const key = `${e.file}:${e.line}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export interface ProblemSpec {
  file: string;
  /** 0-based, as VS Code wants it. */
  line: number;
  severity: Severity;
  message: string;
  beliefId: number;
}

/** One problem per evidence line of each broken or weakened belief. */
export function problemsFor(card: Card): ProblemSpec[] {
  const problems: ProblemSpec[] = [];
  for (const item of card.items) {
    const label = item.label ?? item.verdict?.verdict.toUpperCase() ?? "CHANGED";
    const reason = item.verdict?.reason ? ` ${item.verdict.reason}` : "";
    for (const loc of locationsOf(item)) {
      problems.push({
        file: loc.file,
        line: Math.max(0, loc.line - 1),
        severity: severityOf(item),
        message: `${label} #${item.id}: ${item.text}.${reason}`,
        beliefId: item.id,
      });
    }
  }
  return problems;
}

/** Status bar text, e.g. "1 belief broke" or "all 4 hold". */
export function statusText(card: Card | undefined): string {
  if (!card) return "Belief Diff";
  const n = card.items.length;
  if (n === 0) return card.totalBeliefs === 0 ? "Belief Diff: no beliefs" : `Belief Diff: all ${card.totalBeliefs} hold`;
  return n === 1 ? "Belief Diff: 1 belief broke" : `Belief Diff: ${n} broke or weakened`;
}

/** Same headline as the terminal card. */
export function headline(card: Card): string {
  const n = card.items.length;
  if (n === 0) return `All ${card.totalBeliefs} of your beliefs still hold.`;
  return `${n} of your ${card.totalBeliefs} beliefs ${n === 1 ? "broke" : "broke or weakened"}.`;
}

/** `bd pin <id>` prints "Pinned #3 as a test: tests/belief-3.test.js"; pull the path out. */
export function pinnedPath(output: string): string | undefined {
  const m = /Pinned #\d+ as a test: (.+)/.exec(output);
  return m?.[1]?.trim();
}

/** Parse `bd card --json`. The CLI prints one JSON line; anything before it (warnings) is skipped. */
export function parseCard(stdout: string): Card {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith("{"));
  if (!line) throw new Error("bd card --json printed no JSON.");
  const card = JSON.parse(line) as Card;
  if (!Array.isArray(card.items)) throw new Error("bd card --json returned an unexpected shape.");
  return card;
}

/**
 * Turn a command setting into an executable and its leading arguments.
 * "" means the `bd` on PATH; a path ending in .js runs with node.
 */
export function resolveCommand(setting: string | undefined, platform = process.platform): { cmd: string; args: string[]; shell: boolean } {
  const s = (setting ?? "").trim().replace(/^"(.*)"$/, "$1");
  if (!s) return { cmd: "bd", args: [], shell: platform === "win32" };
  if (/\.[cm]?js$/i.test(s)) return { cmd: "node", args: ["--disable-warning=ExperimentalWarning", s], shell: false };
  return { cmd: s, args: [], shell: platform === "win32" && !/\.exe$/i.test(s) };
}

/**
 * Arguments for spawn. With `shell: true` (bd.cmd on Windows) Node joins them
 * unquoted for cmd.exe, so quote each one; cmd expands %VAR% even in quotes,
 * so a % can't be passed safely that way.
 */
export function shellArgs(args: string[], shell: boolean): string[] {
  if (!shell) return args;
  return args.map((a) => {
    if (a.includes("%")) {
      throw new Error('A "%" can\'t be passed to bd through the Windows shell. Set "beliefDiff.bdPath" to the full path of bd.js to avoid the shell.');
    }
    return /^[\w./:=-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`;
  });
}

/** A command line to type into a terminal (PowerShell, cmd or a POSIX shell). */
export function terminalLine(setting: string | undefined, args: string[], platform = process.platform): string {
  const { cmd, args: lead } = resolveCommand(setting, platform);
  const quote = (a: string) => (/^[\w./:=\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  const first = quote(cmd);
  // PowerShell runs a quoted program only with the call operator.
  const prefix = platform === "win32" && first.startsWith('"') ? "& " : "";
  return [prefix + first, ...lead.map(quote), ...args.map(quote)].join(" ");
}

/** Where a belief came from, in words. Same wording as the dashboard. */
export function sourceText(item: CardItem): string {
  if (item.sourceType === "pin") return (item.sourceRef ?? "").startsWith("pinned as test") ? "pinned as a test" : "pinned by you";
  if (item.sourceType === "prompt") return "from your prompt";
  return "from a code comment";
}

/** "proven" | "broken" | "likely" | "weak": picks the colour of a verdict card. */
export function tone(item: CardItem): "proven" | "broken" | "likely" | "weak" {
  if (item.source === "probe") return "proven";
  if (item.source === "static") return "broken";
  return item.verdict?.verdict === "weakened" ? "weak" : "likely";
}

/** Beliefs on this card that weren't broken on the last one: what to alert about. */
export function newBreaks(previous: Card | undefined, next: Card): CardItem[] {
  if (!previous) return [];
  const before = new Set(previous.items.map((i) => `${i.id}:${i.label ?? ""}`));
  return next.items.filter((i) => !before.has(`${i.id}:${i.label ?? ""}`));
}

