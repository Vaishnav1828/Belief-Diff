import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { BeliefStatus, type BeliefKind } from "./belief.js";
import { numbered, unifiedDiff, type FileChange } from "./diff.js";
import { FALLBACK_BETA, MODELS, RefusalError, getClient } from "./llm.js";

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
export type Verdict = z.infer<typeof Verdict>;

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

export interface JudgeOptions {
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export async function judgeBelief(input: JudgeInput, opts: JudgeOptions = {}): Promise<Verdict> {
  const response = await getClient().beta.messages.parse({
    model: opts.model ?? MODELS.judge,
    max_tokens: 16000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: {
      effort: opts.effort ?? "high",
      format: betaZodOutputFormat(Verdict),
    },
    system: SYSTEM,
    messages: [{ role: "user", content: renderJudgePrompt(input) }],
  });
  if (response.stop_reason === "refusal") {
    throw new RefusalError(response.stop_details?.category);
  }
  if (!response.parsed_output) {
    throw new Error(`Judge returned no parsable verdict (stop_reason: ${response.stop_reason})`);
  }
  return response.parsed_output;
}
