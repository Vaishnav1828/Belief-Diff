import { ApiError, GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { QuotaExhaustedError, RefusalError, type Provider, type Role, type StructuredRequest } from "./types.js";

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

/** Parse "Please retry in 15h35m59.0s" / "retry in 12.5s" from a 429 message. */
export function parseRetryDelayMs(message: string): number | undefined {
  const m = /retry in\s+(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?/i.exec(message);
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** Longest wait we sit through on a per-minute 429 before giving up. */
const MAX_RETRY_WAIT_MS = 90_000;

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
      // 429s are handled below: a daily quota must not be retried.
      retryOptions: { attempts: 4, initialDelay: 2, maxDelay: 30, httpStatusCodes: [408, 500, 502, 503, 504] },
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    },
  });
  const wait = throttle(opts.rpm ?? 8);
  const modelFor = (role: Role) => opts.defaultModel ?? GEMINI_MODELS[role];
  return {
    name: "gemini",
    modelFor,
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const call = () =>
        client.models.generateContent({
          model: req.model ?? modelFor(req.role),
          contents: req.user,
          config: {
            systemInstruction: req.system,
            responseMimeType: "application/json",
            responseJsonSchema: toGeminiSchema(req.schema),
          },
        });
      let response: Awaited<ReturnType<typeof call>> | undefined;
      for (let attempt = 1; !response; attempt++) {
        await wait();
        try {
          response = await call();
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 429) throw err;
          const delay = parseRetryDelayMs(err.message);
          const daily = /per ?day/i.test(err.message);
          if (daily || delay === undefined || delay > MAX_RETRY_WAIT_MS || attempt >= 3) {
            const label = daily ? "daily" : "rate";
            throw new QuotaExhaustedError(
              `Gemini ${label} quota used up for ${req.model ?? modelFor(req.role)}` +
                (delay ? `; it resets in about ${Math.ceil(delay / 60_000)} min` : ""),
              delay,
            );
          }
          await new Promise((r) => setTimeout(r, delay));
        }
      }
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
