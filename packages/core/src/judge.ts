import { z } from "zod";
import { BeliefStatus, type BeliefKind } from "./belief.js";
import { numbered, unifiedDiff, type FileChange } from "./diff.js";
import { getProvider } from "./provider.js";
import type { Effort, Provider } from "./providers/types.js";

export const Evidence = z.object({
  file: z.string(),
  side: z.enum(["before", "after"]),
  line: z.number().int(),
  snippet: z.string(),
});
export type Evidence = z.infer<typeof Evidence>;

export const Verdict = z.object({
  /** Did the belief hold on the checkpoint code? If not, the belief was wrong to begin with. */
  held_before: z.boolean(),
  verdict: BeliefStatus,
  confidence: z.enum(["low", "medium", "high"]),
  /** The lines that make the case, mostly from the after side. */
  evidence: z.array(Evidence),
  /** One sentence a developer can read on the card. */
  reason: z.string(),
  /**
   * For broken or weakened verdicts: a concrete input or request sequence that
   * shows the belief failing. The probe-test generator starts from this.
   */
  counterexample: z.string().nullable(),
});
/** `analysis` is only filled in by small local models (see VerdictWithAnalysis). */
export type Verdict = z.infer<typeof Verdict> & { analysis?: string };

export interface JudgeInput {
  belief: { text: string; kind: BeliefKind };
  changes: FileChange[];
  /**
   * Unchanged files the judge may need to follow a call (for example the
   * middleware a route uses). Shown once, as context.
   */
  context?: { path: string; content: string }[];
}

const SYSTEM = `You check whether a developer's belief about their codebase is still true after a code change.

A belief is a short claim the developer relies on, such as "students can only see their own orders". You get the belief, the code before the change (the checkpoint) and after it, plus a unified diff.

Decide:
- held_before: was the belief true on the before code? Judge it on its own terms.
- verdict, about the after code:
  - "holds": every path that mattered for the belief still satisfies it. A refactor, rename, move or new code that keeps the claim true holds, even if the diff touches the same lines.
  - "broken": there is a concrete, reachable path where the claim is now false. You must be able to state that path as a counterexample.
  - "weakened": the claim is still true on the main path but now depends on something fragile or has a new narrow exception (for example it holds only while a config flag stays at its default).
  - "unknown": the code shown is not enough to decide. Prefer this over guessing.
- confidence: how sure you are of the verdict.
- evidence: the specific lines (file, side, line number as shown, exact snippet) that decide it. Cite after-side lines for broken or weakened verdicts.
- reason: one plain sentence for the developer, naming the cause.
- counterexample: for broken or weakened, a concrete request sequence or input that shows the failure; otherwise null.

Judge the belief as the developer means it, not as a code reviewer. Style, performance and unrelated bugs do not matter. Do not call a belief broken because of code that is not reachable, and do not call it holds because the code looks tidy. Trace caches, early returns, middleware order, default parameters, unit conversions and query filters carefully: that is where beliefs break silently.`;

export function renderJudgePrompt(input: JudgeInput): string {
  const parts: string[] = [];
  parts.push(`<belief kind="${input.belief.kind}">${input.belief.text}</belief>`);
  for (const change of input.changes) {
    parts.push(`<file path="${change.path}">`);
    parts.push(
      change.before === null
        ? "<before>(file did not exist)</before>"
        : `<before>\n${numbered(change.before)}\n</before>`,
    );
    parts.push(
      change.after === null
        ? "<after>(file deleted)</after>"
        : `<after>\n${numbered(change.after)}\n</after>`,
    );
    parts.push(`<diff>\n${unifiedDiff(change)}</diff>`);
    parts.push(`</file>`);
  }
  for (const ctx of input.context ?? []) {
    parts.push(`<unchanged_file path="${ctx.path}">\n${numbered(ctx.content)}\n</unchanged_file>`);
  }
  return parts.join("\n");
}

/**
 * Small local models do much better when they write their reasoning before
 * the verdict, and they reach for "unknown" too often. These additions are
 * only used for providers marked smallModel, so hosted-model results stay
 * comparable.
 */
export const VerdictWithAnalysis = z.object({
  /** Step-by-step working, written before the verdict. */
  analysis: z.string(),
  ...Verdict.shape,
});

const SMALL_MODEL_GUIDE = `

Work in this order, and write your working in "analysis" before filling any other field:
1. Restate the belief as a concrete condition the code must meet.
2. Go through each changed part of the diff and say whether it affects that condition, and how.
3. Check the places beliefs usually break silently: what a cache is keyed on, which router or middleware a route is mounted behind, unit conversions, a value stored before it is checked, query filters and schema constraints, new imports, and what gets logged.
4. Then decide.

Rules for the verdict:
- Use "unknown" only when the code the belief is about is not shown at all. If it is shown, decide "holds" or "broken".
- A change that touches the same code but keeps the condition true is "holds".
- If you can describe a concrete request or input that makes the belief false, it is "broken".`;

export interface JudgeOptions {
  provider?: Provider;
  model?: string;
  effort?: Effort;
}

export async function judgeBelief(input: JudgeInput, opts: JudgeOptions = {}): Promise<Verdict> {
  const provider = opts.provider ?? getProvider();
  if (provider.smallModel) {
    return provider.generate({
      role: "judge",
      system: SYSTEM + SMALL_MODEL_GUIDE,
      user: renderJudgePrompt(input),
      schema: VerdictWithAnalysis,
      model: opts.model,
    });
  }
  return provider.generate({
    role: "judge",
    system: SYSTEM,
    user: renderJudgePrompt(input),
    schema: Verdict,
    effort: opts.effort ?? "high",
    model: opts.model,
  });
}
