import type { BeliefStatus } from "./belief.js";

export type ExpectedStatus = Exclude<BeliefStatus, "unknown">;

/** "alarm" means the belief would appear on the card. */
export function isAlarm(status: BeliefStatus): boolean {
  return status === "broken" || status === "weakened";
}

export interface ScoredCase {
  id: string;
  expected: ExpectedStatus;
  got: BeliefStatus | "error";
}

export interface Score {
  total: number;
  /** Alarm vs no alarm matches: this is the number the gate uses. */
  correct: number;
  /** Exact status matches (broken vs weakened counted separately). */
  exact: number;
  /** Harmless changes flagged as broken or weakened. */
  falseAlarms: string[];
  /** Real breaks the judge said held or could not decide. */
  misses: string[];
  /** Cases with no verdict (API error or skipped). Always counted as wrong. */
  errors: string[];
  passedGate: boolean;
}

/** Gate from the build plan: at least 16 of 20 verdicts right. */
export const GATE_RATIO = 0.8;

export function scoreVerdicts(cases: ScoredCase[], gateRatio = GATE_RATIO): Score {
  let correct = 0;
  let exact = 0;
  const falseAlarms: string[] = [];
  const misses: string[] = [];
  const errors: string[] = [];
  for (const c of cases) {
    if (c.got === "error") {
      errors.push(c.id);
      continue;
    }
    if (c.got === c.expected) exact++;
    const shouldAlarm = isAlarm(c.expected);
    const didAlarm = isAlarm(c.got);
    if (shouldAlarm === didAlarm) correct++;
    else if (didAlarm) falseAlarms.push(c.id);
    else misses.push(c.id);
  }
  return {
    total: cases.length,
    correct,
    exact,
    falseAlarms,
    misses,
    errors,
    passedGate: cases.length > 0 && correct >= Math.ceil(cases.length * gateRatio),
  };
}
