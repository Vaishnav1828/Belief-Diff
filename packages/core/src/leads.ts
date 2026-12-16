import { structuredPatch } from "diff";
import type { BeliefKind } from "./belief.js";
import type { Evidence } from "./judge.js";
import type { FileChange } from "./diff.js";

/**
 * Leads: spots in a diff where beliefs usually break quietly, found with
 * plain pattern matching (no model). A lead is not a verdict. It is shown to
 * the judge as a question it must answer, and for access and behaviour
 * beliefs it can start a probe test even when the judge says "holds": a
 * probe that passes on the checkpoint and fails on the new code is proof,
 * whatever the judge thought.
 *
 * This exists because a 7B local model rarely finds a cache-key leak on its
 * own (it answers "none" when asked to break the belief), but answers
 * "does this specific cache, keyed by req.originalUrl, break it?" far better.
 */
export type LeadKind = "cache-key" | "env-config" | "guard-removed" | "owner-filter-removed";

export interface Lead {
  kind: LeadKind;
  file: string;
  evidence: Evidence;
  /** One sentence for the developer: what the lead is. */
  summary: string;
  /** A concrete way it could break a belief, used as the probe's counterexample. */
  scenario: string;
  /** For env-config: the constant that moved to the environment. */
  symbol?: string;
  /**
   * The shape of a probe test for this lead, as a code outline with blanks.
   * Code models follow an outline far more closely than steps in prose.
   */
  outline?: string;
}

interface Line {
  text: string;
  /** 1-based line number on its own side. */
  line: number;
}

function addedAndRemoved(change: FileChange): { added: Line[]; removed: Line[] } {
  const patch = structuredPatch("a", "b", change.before ?? "", change.after ?? "", undefined, undefined, { context: 0 });
  const added: Line[] = [];
  const removed: Line[] = [];
  for (const hunk of patch.hunks) {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const l of hunk.lines) {
      if (l.startsWith("+")) added.push({ text: l.slice(1), line: newLine++ });
      else if (l.startsWith("-")) removed.push({ text: l.slice(1), line: oldLine++ });
      else {
        oldLine++;
        newLine++;
      }
    }
  }
  return { added, removed };
}

/** Words that tie a cache key or a query to the person asking. */
const PER_USER = /user|session|token|account|owner|tenant|role|auth/i;

const CACHE_CALL = /\b(\w*cache\w*)\s*\(\s*([^,()]+(?:\([^()]*\))?)\s*,/i;
const CACHE_METHOD = /\b(\w*cache\w*)\.(?:get|set|has)\(\s*([^,()]+(?:\([^()]*\))?)\s*[,)]/i;

function cacheLead(path: string, added: Line[]): Lead | undefined {
  const keys: { key: string; at: Line }[] = [];
  for (const l of added) {
    for (const re of [CACHE_CALL, CACHE_METHOD]) {
      const m = re.exec(l.text);
      if (m && !/^(function|if|while|for)$/.test(m[1]!)) keys.push({ key: m[2]!.trim(), at: l });
    }
  }
  if (keys.length === 0 || keys.some((k) => PER_USER.test(k.key))) return undefined;
  // The call site that names the real key (req.originalUrl) beats a helper's parameter name (key).
  const best = keys.find((k) => /[.[]/.test(k.key)) ?? keys[0]!;
  return {
    kind: "cache-key",
    file: path,
    evidence: { file: path, side: "after", line: best.at.line, snippet: best.at.text.trim() },
    summary: `A new cache in ${path} is keyed by \`${best.key}\`, which doesn't include the user, so one user's cached response can be served to another.`,
    outline: CACHE_OUTLINE,
    scenario:
      `Two different users make the same request one after the other, within the cache's lifetime. The cache in ${path} is keyed by \`${best.key}\`, which is the same for both, so the second user gets the first user's cached response (their data). ` +
      `As a test: (1) user A creates something of their own, (2) user A requests the cached route, (3) user B, a different existing user, requests the same URL, (4) assert that B's response does not contain the id of A's item.`,
  };
}

const CACHE_OUTLINE = `One test case, every step in this order, in ONE running app (start it fresh for this test):
  // 1. user A creates something of their own, through the app
  const created = /* user A creates an item, e.g. an order */;
  // 2. user A requests the cached route; this fills the cache
  await /* user A GETs the route the cache is on */;
  // 3. user B, a different existing user, requests the SAME url
  const seen = /* user B GETs the same route */;
  // 4. B must not get A's item: compare ids, with a plain-words message
  expect(/* the ids in seen's body */, "B got A's item " + /* created id */).not.toContain(/* created id */);`;

const CONST_DEF = /\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/;

function envLeads(path: string, added: Line[], removed: Line[]): Lead[] {
  const leads: Lead[] = [];
  for (const l of added) {
    const m = CONST_DEF.exec(l.text);
    const env = m && /process\.env\.([A-Za-z_]\w*)|process\.env\[["']([^"']+)["']\]/.exec(m[2]!);
    if (!m || !env) continue;
    const name = m[1]!;
    const wasFixed = removed.some((r) => {
      const old = CONST_DEF.exec(r.text);
      return old?.[1] === name && !/process\.env/.test(old[2]!);
    });
    if (!wasFixed) continue;
    const variable = env[1] ?? env[2]!;
    leads.push({
      kind: "env-config",
      file: path,
      symbol: name,
      evidence: { file: path, side: "after", line: l.line, snippet: l.text.trim() },
      summary: `${name} was a fixed value and now comes from the environment variable ${variable}, so it can change without a code change.`,
      scenario: `Start the app with ${variable} set to a larger number, or to a value that isn't a number: Number() gives NaN, and every comparison with NaN is false, so a check against ${name} stops applying.`,
    });
  }
  return leads;
}

const GUARD = /\b(require[A-Z]\w*|ensure[A-Z]\w*|isAdmin|authori[sz]e\w*|authenticate\w*)\b/g;

function count(text: string | null, re: RegExp): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of (text ?? "").matchAll(re)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  return counts;
}

function guardLeads(change: FileChange, removed: Line[]): Lead[] {
  if (change.after === null) return [];
  const before = count(change.before, GUARD);
  const after = count(change.after, GUARD);
  const leads: Lead[] = [];
  for (const [name, n] of before) {
    if ((after.get(name) ?? 0) >= n) continue;
    const at = removed.find((r) => r.text.includes(name));
    if (!at) continue;
    leads.push({
      kind: "guard-removed",
      file: change.path,
      evidence: { file: change.path, side: "before", line: at.line, snippet: at.text.trim() },
      summary: `${name} is used fewer times in ${change.path} than before, so a route that was behind it may not be any more.`,
      scenario: `Call the route that used to be behind ${name} as a user that ${name} would have stopped, and see it succeed.`,
    });
  }
  return leads;
}

const OWNER = /\buser_id\b|\bowner_id\b|req\.user\b/g;

function ownerLead(change: FileChange, removed: Line[]): Lead | undefined {
  if (change.after === null || change.before === null) return undefined;
  const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  if (total(count(change.after, OWNER)) >= total(count(change.before, OWNER))) return undefined;
  const at = removed.find((r) => /\buser_id\b|\bowner_id\b|req\.user\b/.test(r.text));
  if (!at) return undefined;
  return {
    kind: "owner-filter-removed",
    file: change.path,
    evidence: { file: change.path, side: "before", line: at.line, snippet: at.text.trim() },
    summary: `A filter on the owner (user_id / req.user) was removed in ${change.path}, so a query may now return other users' rows.`,
    scenario: `User A creates a record, then user B asks for it (or lists records) and gets A's record back.`,
  };
}

/** Scan a change for leads. Pure pattern matching: fast, no model. */
export function findLeads(changes: FileChange[]): Lead[] {
  const leads: Lead[] = [];
  for (const change of changes) {
    if (change.after === null) continue;
    const { added, removed } = addedAndRemoved(change);
    const cache = cacheLead(change.path, added);
    if (cache) leads.push(cache);
    leads.push(...envLeads(change.path, added, removed));
    leads.push(...guardLeads(change, removed));
    const owner = ownerLead(change, removed);
    if (owner) leads.push(owner);
  }
  return leads;
}

/** Beliefs about who can see or read what. A cache or a lost owner filter breaks these, not "only admins can change X". */
const ABOUT_SEEING = /\b(see|sees|seen|view|views|read|reads|list|lists|own|their|visible|private|leak\w*)\b/i;

/** The leads that bear on one belief. */
export function leadsFor(belief: { text: string; kind: BeliefKind; anchors?: { symbol?: string }[] }, leads: Lead[]): Lead[] {
  return leads.filter((lead) => {
    switch (lead.kind) {
      case "cache-key":
      case "owner-filter-removed":
        return belief.kind === "access" && ABOUT_SEEING.test(belief.text);
      case "guard-removed":
        return belief.kind === "access";
      case "env-config":
        return (
          belief.text.includes(lead.symbol!) || (belief.anchors ?? []).some((a) => a.symbol === lead.symbol)
        );
    }
  });
}

/** Leads strong enough to start a probe test on their own (an env value is at its default in a test, so not those). */
export function probeWorthy(lead: Lead): boolean {
  return lead.kind !== "env-config";
}
