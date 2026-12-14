import type { z } from "zod";

/** What a call is for. Each provider picks a default model per role. */
export type Role = "judge" | "extractor" | "triage";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StructuredRequest<T> {
  role: Role;
  system: string;
  user: string;
  /** Output schema. The provider asks the model for JSON in this shape and validates it. */
  schema: z.ZodType<T>;
  /** How hard to think. Providers without an equivalent ignore it. */
  effort?: Effort;
  /** Override the provider's default model for this role. */
  model?: string;
}

export interface Provider {
  name: "anthropic" | "gemini" | "ollama";
  modelFor(role: Role): string;
  generate<T>(req: StructuredRequest<T>): Promise<T>;
  /**
   * A small local model. The judge and extractor add a think-first field and
   * worked examples for these; hosted models keep the plain prompts.
   */
  smallModel?: boolean;
  /**
   * Plain-text reply, no schema. Used for code from small local models, which
   * write it far more reliably outside a JSON string.
   */
  generateText?(req: Omit<StructuredRequest<unknown>, "schema">): Promise<string>;
  /** Load the model ahead of the first real call, where that is slow. */
  warmUp?(role?: Role): Promise<void>;
}

/** The model declined to answer (a safety filter, not an error in our request). */
export class RefusalError extends Error {
  constructor(public readonly category: string | null | undefined) {
    super(`Model declined the request (${category ?? "no reason given"})`);
  }
}

/**
 * The provider's quota is used up (for example a free-tier daily limit).
 * Callers should stop sending requests rather than retry.
 */
export class QuotaExhaustedError extends Error {
  constructor(message: string, public readonly retryAfterMs?: number) {
    super(message);
  }
}
