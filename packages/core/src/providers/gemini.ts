import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { RefusalError, type Provider, type Role, type StructuredRequest } from "./types.js";

/**
 * Gemini 3.8 Flash is on the Gemini API free tier. Override with
 * BELIEF_DIFF_MODEL (or --model in the spike) if your key has other models.
 */
export const GEMINI_MODELS: Record<Role, string> = {
  judge: "gemini-3.8-flash",
  extractor: "gemini-3.8-flash",
  triage: "gemini-3.8-flash",
};

/**
 * Spaces out request starts so a free-tier key stays under its
 * requests-per-minute limit. The SDK also retries 429s with backoff.
 */
function throttle(rpm: number) {
  const gapMs = rpm > 0 ? 60_000 / rpm : 0;
  let nextAt = 0;
  return async () => {
    const now = Date.now();
    const wait = Math.max(0, nextAt - now);
    nextAt = Math.max(now, nextAt) + gapMs;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  };
}

/** Gemini's JSON Schema subset has no `$schema` keyword. */
export function toGeminiSchema(schema: z.ZodType): unknown {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

export interface GeminiOptions {
  apiKey?: string;
  defaultModel?: string;
  /** Requests per minute. Free-tier keys allow roughly 10; default 8 leaves headroom. 0 turns it off. */
  rpm?: number;
  /** Custom fetch, for tests. */
  fetch?: typeof fetch;
}

/** Gemini API. Reads GEMINI_API_KEY (or GOOGLE_API_KEY). */
export function geminiProvider(opts: GeminiOptions = {}): Provider {
  const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("Set GEMINI_API_KEY to use the Gemini provider.");
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      retryOptions: { attempts: 6, initialDelay: 5, maxDelay: 60 },
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    },
  });
  const wait = throttle(opts.rpm ?? 8);
  const modelFor = (role: Role) => opts.defaultModel ?? GEMINI_MODELS[role];
  return {
    name: "gemini",
    modelFor,
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      await wait();
      const response = await client.models.generateContent({
        model: req.model ?? modelFor(req.role),
        contents: req.user,
        config: {
          systemInstruction: req.system,
          responseMimeType: "application/json",
          responseJsonSchema: toGeminiSchema(req.schema),
        },
      });
      const candidate = response.candidates?.[0];
      const finish = candidate?.finishReason;
      if (response.promptFeedback?.blockReason) throw new RefusalError(response.promptFeedback.blockReason);
      if (finish === "SAFETY" || finish === "PROHIBITED_CONTENT" || finish === "BLOCKLIST") {
        throw new RefusalError(finish);
      }
      const text = response.text;
      if (!text) throw new Error(`No output (finishReason: ${finish ?? "unknown"})`);
      return req.schema.parse(JSON.parse(text));
    },
  };
}
