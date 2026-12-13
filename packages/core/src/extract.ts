import { z } from "zod";
import { BeliefKind } from "./belief.js";
import { getProvider } from "./provider.js";
import type { Provider } from "./providers/types.js";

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

/** Worked examples for small local models, on a different app so they don't leak answers. */
const SMALL_MODEL_EXAMPLES = `

Guidance:
- One rule is one belief, even when the prompt says it two ways ("use X, we never use Y" is one belief: "external calls use X, never Y"; "it throws and never returns null" is one belief).
- Keep the developer's specific names: file names, function names, libraries, numbers.
- The change being asked for is not a belief. Only rules the developer states about how the code works, or must keep working, are beliefs.

Examples (from a different app):
Prompt: "Add tags to blog posts. Drafts must stay invisible to anonymous visitors."
Beliefs: [{"text": "Anonymous visitors cannot see draft posts", "kind": "access"}]

Prompt: "The test suite is slow, speed it up."
Beliefs: []

Prompt: "Move image uploads to S3. We always resize with sharp before storing, keep it that way."
Beliefs: [{"text": "Images are resized with sharp before they are stored", "kind": "dependency"}]

Prompt: "Refactor session.ts. Sessions expire after 30 days of inactivity and the cookie is httpOnly, don't change that."
Beliefs: [{"text": "Sessions expire after 30 days of inactivity", "kind": "behaviour"}, {"text": "The session cookie is httpOnly", "kind": "behaviour"}]`;

export async function extractBeliefs(
  prompt: string,
  opts: { provider?: Provider; model?: string } = {},
): Promise<Extraction> {
  const provider = opts.provider ?? getProvider();
  return provider.generate({
    role: "extractor",
    system: provider.smallModel ? SYSTEM + SMALL_MODEL_EXAMPLES : SYSTEM,
    user: `<developer_prompt>\n${prompt}\n</developer_prompt>`,
    schema: Extraction,
    effort: "medium",
    model: opts.model,
  });
}
