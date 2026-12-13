import type { BeliefKind, ExpectedStatus } from "@belief-diff/core";

/**
 * One edit an "agent" made to a file in the toy repo.
 * - `replace`: [old, new] pairs applied in order to the before file; each `old` must appear exactly once.
 * - `after`: the whole new file (use for new files; set `deleted` to remove a file).
 */
export type Edit =
  | { path: string; replace: [string, string][] }
  | { path: string; after: string }
  | { path: string; deleted: true };

export interface SpikeCase {
  id: string;
  /** The pinned belief being checked. */
  belief: { text: string; kind: BeliefKind };
  /** The task the agent was given, shown in the report for context. */
  agentTask: string;
  edits: Edit[];
  /** Unchanged toy-repo files the judge may need, such as the middleware a route relies on. */
  context?: string[];
  expected: ExpectedStatus;
  /** Why the label is what it is: the answer key for a human reading the report. */
  why: string;
}

export interface ExtractionCase {
  id: string;
  prompt: string;
  /** Allowed number of beliefs. */
  min: number;
  max: number;
  /**
   * Each inner list is one belief we expect, as keywords that must all appear
   * (case-insensitive) in one extracted belief's text.
   */
  mustCover: string[][];
}
