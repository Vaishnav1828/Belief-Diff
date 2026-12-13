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

/** Keep the model in memory between calls so only the first one pays the load time. */
const KEEP_ALIVE = "30m";

/** True when nothing is listening at the host, as opposed to a slow or dropped request. */
function isConnectionRefused(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string } })?.cause;
  return cause?.code === "ECONNREFUSED" || /ECONNREFUSED/.test(String(err));
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || /fetch failed|socket|ECONNRESET|timeout/i.test(String(err));
}

export function ollamaProvider(opts: OllamaOptions = {}): Provider {
  const host = opts.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
  const numCtx = opts.numCtx ?? Number(process.env.OLLAMA_NUM_CTX ?? 16384);
  const client = new Ollama({ host, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  const modelFor = (role: Role) => opts.defaultModel ?? OLLAMA_MODELS[role];

  function explain(err: unknown, model: string): Error {
    // ollama-js throws a ResponseError (not exported) with status_code set.
    if ((err as { status_code?: number }).status_code === 404) {
      return new Error(`Ollama doesn't have ${model} yet. Run: ollama pull ${model}`);
    }
    if (isConnectionRefused(err)) {
      return new Error(`Can't reach Ollama at ${host}. Is it running? Start it with: ollama serve`);
    }
    if (isNetworkError(err)) {
      return new Error(`Ollama dropped the request (${String(err)}). The machine may be short on memory for ${model}.`);
    }
    return err instanceof Error ? err : new Error(String(err));
  }

  /**
   * Streams the reply. A non-streamed reply only sends headers once the whole
   * answer is ready, and on a slow laptop that can pass Node's 5-minute
   * headers timeout and look like a dropped connection.
   */
  async function chatOnce<T>(req: StructuredRequest<T>, model: string): Promise<string> {
    const stream = await client.chat({
      model,
      stream: true,
      keep_alive: KEEP_ALIVE,
      // Ollama constrains decoding to this JSON Schema.
      format: toPlainJsonSchema(req.schema) as object,
      options: { temperature: 0, num_ctx: numCtx },
      messages: [
        { role: "system", content: `${req.system}\n\nAnswer with JSON only, matching the given schema.` },
        { role: "user", content: req.user },
      ],
    });
    let content = "";
    for await (const part of stream) content += part.message.content;
    return content;
  }

  return {
    name: "ollama",
    smallModel: true,
    modelFor,

    /** Loads the model into memory so the first real call doesn't pay for it. */
    async warmUp(role: Role = "judge") {
      const model = modelFor(role);
      try {
        await client.generate({ model, prompt: "", keep_alive: KEEP_ALIVE, options: { num_ctx: numCtx } });
      } catch (err) {
        throw explain(err, model);
      }
    },

    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const model = req.model ?? modelFor(req.role);
      let content: string;
      try {
        content = await chatOnce(req, model);
      } catch (err) {
        // One retry for a dropped request (not for "not running" or "not pulled").
        if (isConnectionRefused(err) || !isNetworkError(err)) throw explain(err, model);
        try {
          content = await chatOnce(req, model);
        } catch (retryErr) {
          throw explain(retryErr, model);
        }
      }
      return req.schema.parse(JSON.parse(content));
    },
  };
}
