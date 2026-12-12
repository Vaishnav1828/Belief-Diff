import Anthropic from "@anthropic-ai/sdk";

/** Model IDs from the design doc. Opus 5.5 judges and extracts; Haiku 5.5 triages. */
export const MODELS = {
  judge: "claude-opus-5-5",
  extractor: "claude-opus-5-5",
  triage: "claude-haiku-5-5",
} as const;

/**
 * Server-side refusal fallback: if a safety classifier declines a request
 * (a code diff full of auth logic can look "cyber" to a classifier), the API
 * reruns it on a fallback model inside the same call instead of failing.
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01" as const;

let client: Anthropic | undefined;

/**
 * Credentials resolve the SDK's usual way: ANTHROPIC_API_KEY, or the profile
 * saved by `ant auth login`.
 */
export function getClient(): Anthropic {
  client ??= new Anthropic();
  return client;
}

export class RefusalError extends Error {
  constructor(public readonly category: string | null | undefined) {
    super(`Model declined the request (category: ${category ?? "unknown"})`);
  }
}
