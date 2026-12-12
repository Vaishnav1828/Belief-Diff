import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { RefusalError, type Provider, type Role, type StructuredRequest } from "./types.js";

/** Model IDs from the design doc. Opus 5.5 judges and extracts; Haiku 5.5 triages. */
export const ANTHROPIC_MODELS: Record<Role, string> = {
  judge: "claude-opus-5-5",
  extractor: "claude-opus-5-5",
  triage: "claude-haiku-5-5",
};

/**
 * Server-side refusal fallback: if a safety classifier declines a request
 * (a diff full of auth logic can look risky to a classifier), the API reruns
 * it on a fallback model inside the same call instead of failing.
 */
const FALLBACK_BETA = "server-side-fallback-2026-07-01" as const;

/**
 * Claude API. Credentials resolve the SDK's usual way: ANTHROPIC_API_KEY, or
 * the profile saved by `ant auth login`.
 */
export function anthropicProvider(defaultModel?: string): Provider {
  const client = new Anthropic();
  const modelFor = (role: Role) => defaultModel ?? ANTHROPIC_MODELS[role];
  return {
    name: "anthropic",
    modelFor,
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const response = await client.beta.messages.parse({
        model: req.model ?? modelFor(req.role),
        max_tokens: 16000,
        betas: [FALLBACK_BETA],
        fallbacks: "default",
        thinking: { type: "adaptive" },
        output_config: { effort: req.effort ?? "medium", format: betaZodOutputFormat(req.schema) },
        system: req.system,
        messages: [{ role: "user", content: req.user }],
      });
      if (response.stop_reason === "refusal") throw new RefusalError(response.stop_details?.category);
      if (!response.parsed_output) {
        throw new Error(`No parsable output (stop_reason: ${response.stop_reason})`);
      }
      return response.parsed_output as T;
    },
  };
}
