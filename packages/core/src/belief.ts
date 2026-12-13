import { z } from "zod";

/**
 * The six kinds of belief from the design doc. The kind decides how a belief
 * is checked: static checks for location/dependency/data, the LLM judge for
 * behaviour/contract, and probe tests for access/behaviour.
 */
export const BeliefKind = z.enum([
  "access",
  "behaviour",
  "location",
  "contract",
  "dependency",
  "data",
]);
export type BeliefKind = z.infer<typeof BeliefKind>;

export const BeliefSourceType = z.enum(["pin", "prompt", "comment"]);
export type BeliefSourceType = z.infer<typeof BeliefSourceType>;

export const Criticality = z.enum(["high", "normal"]);
export type Criticality = z.infer<typeof Criticality>;

export const BeliefStatus = z.enum(["holds", "broken", "weakened", "unknown"]);
export type BeliefStatus = z.infer<typeof BeliefStatus>;

/** A file or symbol a belief is about. `symbol` is optional for whole-file beliefs. */
export const Anchor = z.object({
  file: z.string(),
  symbol: z.string().optional(),
});
export type Anchor = z.infer<typeof Anchor>;

export const Belief = z.object({
  id: z.string(),
  text: z.string(),
  kind: BeliefKind,
  anchors: z.array(Anchor),
  source: z.object({
    type: BeliefSourceType,
    /** The prompt text, the pin command, or file:line of a `// belief:` comment. */
    ref: z.string(),
  }),
  criticality: Criticality,
  status: BeliefStatus.default("unknown"),
  /** Commit the status was last checked at. */
  checkedAt: z.string().optional(),
});
export type Belief = z.infer<typeof Belief>;

/** Access, money and personal data beliefs sort first on the card. */
export function defaultCriticality(kind: BeliefKind, text: string): Criticality {
  if (kind === "access") return "high";
  if (/\b(price|payment|money|refund|paise|password|email|personal|pii)\b/i.test(text)) {
    return "high";
  }
  return "normal";
}

/**
 * Best guess at a pinned belief's kind from its wording, so `bd pin` needs no
 * model call. `--kind` overrides it.
 */
export function guessKind(text: string): BeliefKind {
  const t = text.toLowerCase();
  if (/\b(lives in|is in|are in|located in|defined in|kept in)\b/.test(t)) return "location";
  if (/\b(unique|column|table|schema|not null|foreign key|primary key|migration)\b/.test(t)) return "data";
  if (/\b(import|imports|library|package|dependency|axios|fetch|lodash|never use|we use)\b/.test(t)) return "dependency";
  if (/\b(returns?|throws?|null|undefined|never returns|always returns)\b/.test(t)) return "contract";
  if (/\b(only|can't|cannot|can not|admins?|permission|access|their own|logged[- ]in|authori[sz]ed)\b/.test(t)) {
    return "access";
  }
  return "behaviour";
}
