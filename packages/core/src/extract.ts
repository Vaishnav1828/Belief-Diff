import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { BeliefKind } from "./belief.js";
import { FALLBACK_BETA, MODELS, RefusalError, getClient } from "./llm.js";

export const ExtractedBelief = z.object({
  text: z.string(),
  kind: BeliefKind,
  /** Files or symbols the claim names, as the developer wrote them. Resolved later with tree-sitter. */
  anchor_hints: z.array(z.string()),
  /** The words in the prompt this belief comes from. */
  quote: z.string(),
});
export type ExtractedBelief = z.infer<typeof ExtractedBelief>;

export const Extraction = z.object({
  beliefs: z.array(ExtractedBelief),
  /** Claims considered and dropped, with the test they failed. Kept for the spike report. */
  rejected: z.array(
    z.object({
      claim: z.string(),
      failed_test: z.enum(["specific", "checkable", "held"]),
    }),
  ),
});
export type Extraction = z.infer<typeof Extraction>;

const SYSTEM = `You read a prompt a developer gave a coding agent and pull out the beliefs about their codebase that the prompt shows they hold and rely on.

A belief is one short, checkable claim about this repository. Keep a claim only if it passes all three tests:
1. Specific: it names a place, a value, a rule or a contract in this repo. "Auth is messy" fails. "Only admins can reach /admin routes" passes.
2. Checkable: code, a schema or a test could show it true or false.
3. Held: the developer states it or clearly takes it for granted. A request for new behaviour is a belief about how the code should behave after the change only when the developer states the rule ("15-minute expiry like login" gives "reset links expire after 15 minutes" and "login links expire after 15 minutes"). Never add claims from your own guesses about the code.

Return zero to three beliefs. Most prompts hold zero or one. Write each as a present-tense statement a test could check, in the developer's terms. Put the claims you considered and dropped in rejected, with the first test each one failed.

Kinds: access (who can see or do what), behaviour (what the code does, values, timings), location (where something lives), contract (what a function guarantees), dependency (which library or API is used), data (schema rules such as uniqueness).`;

export async function extractBeliefs(prompt: string, opts: { model?: string } = {}): Promise<Extraction> {
  const response = await getClient().beta.messages.parse({
    model: opts.model ?? MODELS.extractor,
    max_tokens: 16000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: betaZodOutputFormat(Extraction) },
    system: SYSTEM,
    messages: [{ role: "user", content: `<developer_prompt>\n${prompt}\n</developer_prompt>` }],
  });
  if (response.stop_reason === "refusal") {
    throw new RefusalError(response.stop_details?.category);
  }
  if (!response.parsed_output) {
    throw new Error(`Extractor returned no parsable output (stop_reason: ${response.stop_reason})`);
  }
  return response.parsed_output;
}
