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

/** A probe test is well under this; a reply that reaches it is looping. */
const MAX_TEXT_TOKENS = 3000;
/** A verdict or an extraction is a few hundred tokens. */
const MAX_JSON_TOKENS = 1500;

/** Keep the model in memory between calls so only the first one pays the load time. */
const KEEP_ALIVE = "30m";

/** True when nothing is listening at the host, as opposed to a slow or dropped request. */
function isConnectionRefused(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string } })?.cause;
  return cause?.code === "ECONNREFUSED" || /ECONNREFUSED/.test(String(err));
}

/** The low-level reason, such as "ECONNREFUSED 127.0.0.1:11434", so a report says what Node actually saw. */
function detail(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string; errors?: { message?: string }[] } })?.cause;
  const inner = cause?.errors?.map((e) => e.message).join("; ") || cause?.message || cause?.code;
  return inner ? String(inner) : String((err as Error)?.message ?? err);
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
      return new Error(`Can't reach Ollama at ${host} (${detail(err)}). Is it running? Start it with: ollama serve`);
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
  async function chatOnce(req: Omit<StructuredRequest<unknown>, "schema">, model: string, format?: object): Promise<string> {
    const stream = await client.chat({
      model,
      stream: true,
      keep_alive: KEEP_ALIVE,
      // With a schema, Ollama constrains decoding to it.
      ...(format ? { format } : {}),
      options: {
        temperature: 0,
        num_ctx: numCtx,
        // A cap so a model stuck in a loop stops instead of running for minutes.
        num_predict: format ? MAX_JSON_TOKENS : MAX_TEXT_TOKENS,
      },
      messages: [
        {
          role: "system",
          content: format ? `${req.system}\n\nAnswer with JSON only, matching the given schema.` : req.system,
        },
        { role: "user", content: req.user },
      ],
    });
    let content = "";
    for await (const part of stream) content += part.message.content;
    return content;
  }

  /** One retry for a dropped request (not for "not running" or "not pulled"). */
  async function chat(req: Omit<StructuredRequest<unknown>, "schema">, model: string, format?: object): Promise<string> {
    try {
      return await chatOnce(req, model, format);
    } catch (err) {
      if (isConnectionRefused(err) || !isNetworkError(err)) throw explain(err, model);
      try {
        return await chatOnce(req, model, format);
      } catch (retryErr) {
        throw explain(retryErr, model);
      }
    }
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
      const content = await chat(req, model, toPlainJsonSchema(req.schema) as object);
      return req.schema.parse(JSON.parse(content));
    },

    async generateText(req) {
      return chat(req, req.model ?? modelFor(req.role));
    },
  };
}
