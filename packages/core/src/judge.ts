import { z } from "zod";
import { BeliefStatus, type BeliefKind } from "./belief.js";
import { numbered, unifiedDiff, type FileChange } from "./diff.js";
import type { Lead } from "./leads.js";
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
/** `analysis` is only filled in by small local models (see fromSmallModel). */
export type Verdict = z.infer<typeof Verdict> & { analysis?: string };

export interface JudgeInput {
  belief: { text: string; kind: BeliefKind };
  changes: FileChange[];
  /**
   * Unchanged files the judge may need to follow a call (for example the
   * middleware a route uses). Shown once, as context.
   */
  context?: { path: string; content: string }[];
  /** Spots a pattern scan flagged for this belief (see leads.ts). Small models answer each one. */
  leads?: Lead[];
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

export interface RenderOptions {
  /**
   * Leave out each file's full before text: the diff already carries every
   * line that changed. Halves the prompt, which matters for small local
   * models (slower prompt reading, and they lose track in long prompts).
   */
  compact?: boolean;
}

export function renderJudgePrompt(input: JudgeInput, opts: RenderOptions = {}): string {
  const parts: string[] = [];
  parts.push(`<belief kind="${input.belief.kind}">${input.belief.text}</belief>`);
  for (const change of input.changes) {
    parts.push(`<file path="${change.path}">`);
    if (change.before === null) {
      parts.push("<before>(file did not exist)</before>");
    } else if (!opts.compact) {
      parts.push(`<before>\n${numbered(change.before)}\n</before>`);
    }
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
  const leads = input.leads ?? [];
  if (leads.length > 0) {
    parts.push(
      `<leads>\nA pattern scan of the diff flagged ${leads.length === 1 ? "this spot" : "these spots"}. Check each against the code and answer its lead_N field.\n` +
        leads
          .map(
            (l, i) =>
              `lead_${i + 1}: ${l.summary}\n  at ${l.evidence.file} line ${l.evidence.line} (${l.evidence.side}): ${l.evidence.snippet}\n  how it could break the belief: ${l.scenario}`,
          )
          .join("\n") +
        `\n</leads>`,
    );
  }
  return parts.join("\n");
}

/**
 * Small local models (7B) need the work split into fields they fill in
 * order. Given one free-text "analysis" field, qwen2.5-coder:7b wrote one
 * sentence restating the belief and then answered "unknown" because code it
 * wasn't shown (an imported middleware, the database schema) "might" matter.
 * So for small models:
 * - unshown code is declared unchanged, which is true: the diff is the whole
 *   change, so a belief the diff doesn't touch holds;
 * - "unknown" is not offered;
 * - the model has to try to break the belief (failure_case) before it gives
 *   a verdict, with the usual places beliefs break quietly spelled out;
 * - on the next run it answered "none" for everything, so spots a pattern
 *   scan flags (leads.ts) are put to it as one lead_N question each, and a
 *   lead it says breaks the belief overrides a contradicting "holds".
 * These are only used for providers marked smallModel, so hosted-model
 * results stay comparable.
 */
const SMALL_MODEL_TAIL = {
  /** A concrete way to make the belief false on the new code, or "none". */
  failure_case: z.string(),
  held_before: z.boolean(),
  verdict: z.enum(["holds", "broken", "weakened"]),
  confidence: z.enum(["low", "medium", "high"]),
  evidence: z.array(Evidence),
  reason: z.string(),
  counterexample: z.string().nullable(),
};

export const LeadAnswer = z.enum(["breaks the belief", "weakens the belief", "does not affect the belief"]);
export type LeadAnswer = z.infer<typeof LeadAnswer>;

export const SmallModelVerdict = z.object({
  /** The belief as a concrete condition on the code. */
  condition: z.string(),
  /** Each diff hunk, and whether it touches the condition. */
  what_changed: z.string(),
  ...SMALL_MODEL_TAIL,
});
export type SmallModelVerdict = z.infer<typeof SmallModelVerdict> & { [lead: `lead_${number}`]: LeadAnswer };

/** The small-model schema with one lead_N answer per lead, after what_changed and before failure_case. */
export function smallModelSchema(leadCount: number): z.ZodType<SmallModelVerdict> {
  const leads: Record<string, typeof LeadAnswer> = {};
  for (let i = 1; i <= leadCount; i++) leads[`lead_${i}`] = LeadAnswer;
  return z.object({
    condition: z.string(),
    what_changed: z.string(),
    ...leads,
    ...SMALL_MODEL_TAIL,
  }) as unknown as z.ZodType<SmallModelVerdict>;
}

export const SMALL_MODEL_SYSTEM = `You check whether a developer's belief about their codebase is still true after a code change.

You get the belief, each changed file as it is now (with line numbers) and a unified diff of exactly what changed. The diff is the whole change. Code that is not shown did not change, so assume it still does what its name says (for example a requireAdmin middleware still lets only admins through, and the database still has the same columns). Never answer that you can't tell because some code isn't shown. The only question is: did THIS change make the belief false?

Fill the fields in this order.

1. condition: the belief as a concrete condition on the code. Example: "DELETE /api/account only deletes the account of the user who is logged in".

2. what_changed: one short line per diff hunk: what it does, and whether it touches the condition. Keep every field short; the developer reads one sentence.

3. lead_1, lead_2, ... (only when the prompt has <leads>): a pattern scan flagged these spots. For each, look at the code it points to and answer whether it, as described, makes this belief false ("breaks the belief"), makes it depend on a setting ("weakens the belief"), or "does not affect the belief". Follow the code, don't guess from the summary: a cache whose key doesn't include the user does serve one user's data to another.

4. failure_case: now try hard to break the belief using the code as it is after the change. Describe a concrete sequence of requests or inputs (who sends what, in what order, and what they get back) that makes the condition false. Check these first, because they are where beliefs break quietly:
   - A new cache: what is the key? If the key doesn't include the user (for example it is only the URL or path), then when two different users request the same URL, the second one gets the first one's cached answer.
   - A limit or setting now read from an environment variable or config: what happens when it is set higher, left unset, or is not a number? Number("abc") is NaN, and every comparison with NaN is false.
   - Routes and guards: is the route still behind the same login or admin check, in the same order?
   - Queries: does the query still filter by the owner, and does it still read the column the check needs?
   - A value used before it is checked, an early return, a changed default, or a unit conversion.
   If no request or input can make the condition false, write exactly "none".

5. held_before: was the belief true before the change? Almost always true.

6. verdict:
   - "broken": your failure_case works with the default settings.
   - "weakened": the belief still holds with the default settings, but it now depends on something that can change without a code change (an environment variable, a config value, a flag), or it has a new narrow exception.
   - "holds": your failure_case is "none". A refactor, rename, moved file, shared constant or reformatting that keeps the same behaviour holds, even when it touches the same lines.

7. confidence, evidence (at most 2 lines from the numbered after code that decide it: file, side "after", line number, exact snippet), reason (one plain sentence for the developer naming the cause), counterexample (your failure_case when broken or weakened, otherwise null).`;

/**
 * The stored verdict for a small-model answer: the working goes in
 * `analysis` for debugging. A lead the model said breaks (or weakens) the
 * belief wins over a "holds" verdict that contradicts it.
 */
export function fromSmallModel(out: SmallModelVerdict, leads: Lead[] = []): Verdict {
  const { condition, what_changed, failure_case } = out;
  const verdict: Verdict = {
    held_before: out.held_before,
    verdict: out.verdict,
    confidence: out.confidence,
    evidence: out.evidence,
    reason: out.reason,
    counterexample: out.counterexample,
  };
  const noCase = /^\s*(none|n\/a|no)\b\.?\s*$/i.test(failure_case) || failure_case.trim() === "";
  verdict.counterexample = verdict.verdict === "holds" ? null : (verdict.counterexample ?? (noCase ? null : failure_case));
  const answers = leads.map((lead, i) => ({ lead, answer: out[`lead_${i + 1}`] }));
  const rank = { holds: 0, weakened: 1, broken: 2 } as const;
  for (const { lead, answer } of answers) {
    let says: "broken" | "weakened" | undefined =
      answer === "breaks the belief" ? "broken" : answer === "weakens the belief" ? "weakened" : undefined;
    // A value moved to the environment still works at its default: that is weakened by definition.
    if (says === "broken" && lead.kind === "env-config") says = "weakened";
    if (!says || rank[says] <= rank[verdict.verdict as keyof typeof rank]) continue;
    verdict.verdict = says;
    verdict.reason = lead.summary;
    verdict.counterexample = lead.scenario;
    verdict.evidence = [lead.evidence, ...verdict.evidence.filter((e) => e.side === "after")].slice(0, 4);
  }
  const leadLines = answers.map(({ lead, answer }, i) => `\nLead ${i + 1} (${lead.kind}): ${answer ?? "no answer"}`).join("");
  return {
    ...verdict,
    analysis: `Condition: ${condition}\nWhat changed: ${what_changed}${leadLines}\nTry to break it: ${failure_case}`,
  };
}

export interface JudgeOptions {
  provider?: Provider;
  model?: string;
  effort?: Effort;
}

export async function judgeBelief(input: JudgeInput, opts: JudgeOptions = {}): Promise<Verdict> {
  const provider = opts.provider ?? getProvider();
  if (provider.smallModel) {
    const leads = input.leads ?? [];
    const out = await provider.generate({
      role: "judge",
      system: SMALL_MODEL_SYSTEM,
      user: renderJudgePrompt(input, { compact: true }),
      schema: smallModelSchema(leads.length),
      model: opts.model,
    });
    return fromSmallModel(out, leads);
  }
  return provider.generate({
    role: "judge",
    system: SYSTEM,
    // Hosted models find these on their own; leaving leads out keeps their results comparable.
    user: renderJudgePrompt({ ...input, leads: undefined }),
    schema: Verdict,
    effort: opts.effort ?? "high",
    model: opts.model,
  });
}
