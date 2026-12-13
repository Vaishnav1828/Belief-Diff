import { Ollama } from "ollama";
import { toGeminiSchema as toPlainJsonSchema } from "./gemini.js";
import type { Provider, Role, StructuredRequest } from "./types.js";

/**
 * Runs on your own machine through Ollama, so it is free and has no rate
 * limits. qwen2.5-coder:7b fits a laptop with 8 GB of free memory; pick a
 * bigger model with BELIEF_DIFF_MODEL (or --model) if you have the RAM.
 */
export const OLLAMA_MODELS: Record<Role, string> = {
  judge: "qwen2.5-coder:7b",
  extractor: "qwen2.5-coder:7b",
  triage: "qwen2.5-coder:7b",
};

export interface OllamaOptions {
  /** Defaults to OLLAMA_HOST, then http://127.0.0.1:11434. */
  host?: string;
  defaultModel?: string;
  /**
   * Context window in tokens. Judge prompts carry the before and after code,
   * so the default is raised to 16k. Override with OLLAMA_NUM_CTX.
   */
  numCtx?: number;
  /** Custom fetch, for tests. */
  fetch?: typeof fetch;
}

export function ollamaProvider(opts: OllamaOptions = {}): Provider {
  const host = opts.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
  const numCtx = opts.numCtx ?? Number(process.env.OLLAMA_NUM_CTX ?? 16384);
  const client = new Ollama({ host, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  const modelFor = (role: Role) => opts.defaultModel ?? OLLAMA_MODELS[role];
  return {
    name: "ollama",
    modelFor,
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const model = req.model ?? modelFor(req.role);
      let content: string;
      try {
        const response = await client.chat({
          model,
          stream: false,
          // Ollama constrains decoding to this JSON Schema.
          format: toPlainJsonSchema(req.schema) as object,
          options: { temperature: 0, num_ctx: numCtx },
          messages: [
            { role: "system", content: `${req.system}\n\nAnswer with JSON only, matching the given schema.` },
            { role: "user", content: req.user },
          ],
        });
        content = response.message.content;
      } catch (err) {
        // ollama-js throws a ResponseError (not exported) with status_code set.
        if ((err as { status_code?: number }).status_code === 404) {
          throw new Error(`Ollama doesn't have ${model} yet. Run: ollama pull ${model}`);
        }
        if (err instanceof TypeError || /ECONNREFUSED|fetch failed/i.test(String(err))) {
          throw new Error(`Can't reach Ollama at ${host}. Is it running? Start it with: ollama serve`);
        }
        throw err;
      }
      return req.schema.parse(JSON.parse(content));
    },
  };
}
