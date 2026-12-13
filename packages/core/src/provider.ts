import { anthropicProvider } from "./providers/anthropic.js";
import { geminiProvider } from "./providers/gemini.js";
import { ollamaProvider } from "./providers/ollama.js";
import type { Provider } from "./providers/types.js";

export type ProviderName = Provider["name"];

export interface ProviderConfig {
  provider?: ProviderName;
  /** One model for every role. */
  model?: string;
  /** Gemini only: requests per minute. */
  rpm?: number;
}

/**
 * Which model provider to use, in order:
 * 1. `config.provider`, or BELIEF_DIFF_PROVIDER ("gemini", "ollama" or "anthropic")
 * 2. Gemini if GEMINI_API_KEY (or GOOGLE_API_KEY) is set
 * 3. Claude otherwise
 */
export function resolveProviderName(config: ProviderConfig = {}): ProviderName {
  const explicit = config.provider ?? process.env.BELIEF_DIFF_PROVIDER;
  if (explicit === "gemini" || explicit === "ollama" || explicit === "anthropic") return explicit;
  if (explicit) throw new Error(`Unknown provider "${explicit}". Use "gemini", "ollama" or "anthropic".`);
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY ? "gemini" : "anthropic";
}

export function createProvider(config: ProviderConfig = {}): Provider {
  const model = config.model ?? process.env.BELIEF_DIFF_MODEL;
  const rpmEnv = process.env.BELIEF_DIFF_RPM ? Number(process.env.BELIEF_DIFF_RPM) : undefined;
  switch (resolveProviderName(config)) {
    case "gemini":
      return geminiProvider({ defaultModel: model, rpm: config.rpm ?? rpmEnv });
    case "ollama":
      return ollamaProvider({ defaultModel: model });
    case "anthropic":
      return anthropicProvider(model);
  }
}

let shared: Provider | undefined;

/** The provider used when a caller doesn't pass one. Created on first use. */
export function getProvider(): Provider {
  shared ??= createProvider();
  return shared;
}
