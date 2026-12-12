import { afterEach, describe, expect, it } from "vitest";
import { resolveProviderName } from "../src/provider.js";
import { geminiProvider, toGeminiSchema } from "../src/providers/gemini.js";
import { Verdict } from "../src/judge.js";
import { Extraction } from "../src/extract.js";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("resolveProviderName", () => {
  it("uses Gemini when GEMINI_API_KEY is set", () => {
    delete process.env.BELIEF_DIFF_PROVIDER;
    process.env.GEMINI_API_KEY = "x";
    expect(resolveProviderName()).toBe("gemini");
  });

  it("falls back to Claude without a Gemini key", () => {
    delete process.env.BELIEF_DIFF_PROVIDER;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    expect(resolveProviderName()).toBe("anthropic");
  });

  it("lets an explicit choice win", () => {
    process.env.GEMINI_API_KEY = "x";
    expect(resolveProviderName({ provider: "anthropic" })).toBe("anthropic");
    process.env.BELIEF_DIFF_PROVIDER = "anthropic";
    expect(resolveProviderName()).toBe("anthropic");
    process.env.BELIEF_DIFF_PROVIDER = "openai";
    expect(() => resolveProviderName()).toThrow(/Unknown provider/);
  });
});

// Keywords Gemini's responseJsonSchema accepts (from the @google/genai typings).
const SUPPORTED = new Set([
  "$id", "$defs", "$ref", "$anchor", "type", "format", "title", "description", "enum", "items",
  "prefixItems", "minItems", "maxItems", "minimum", "maximum", "anyOf", "oneOf", "properties",
  "additionalProperties", "required", "propertyOrdering",
]);

function unsupportedKeys(node: unknown, path = "$"): string[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap((n, i) => unsupportedKeys(n, `${path}[${i}]`));
  const out: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (!SUPPORTED.has(k)) out.push(`${path}.${k}`);
    if (k === "properties" || k === "$defs") {
      for (const [name, sub] of Object.entries(v as object)) out.push(...unsupportedKeys(sub, `${path}.${k}.${name}`));
    } else if (typeof v === "object") {
      out.push(...unsupportedKeys(v, `${path}.${k}`));
    }
  }
  return out;
}

describe("Gemini schemas", () => {
  it.each([
    ["Verdict", Verdict],
    ["Extraction", Extraction],
  ])("%s uses only keywords Gemini supports", (_name, schema) => {
    expect(unsupportedKeys(toGeminiSchema(schema))).toEqual([]);
  });

  it("sends the schema and parses the JSON reply", async () => {
    let body: any;
    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: JSON.stringify({ beliefs: [], rejected: [] }) }] },
              finishReason: "STOP",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const provider = geminiProvider({ apiKey: "test", rpm: 0, fetch: fakeFetch });
    const out = await provider.generate({ role: "extractor", system: "sys", user: "hi", schema: Extraction });
    expect(out).toEqual({ beliefs: [], rejected: [] });
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseJsonSchema.required).toEqual(["beliefs", "rejected"]);
    expect(body.systemInstruction.parts[0].text).toBe("sys");
  });

  it("reports a safety block as a refusal", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ candidates: [{ finishReason: "SAFETY" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const provider = geminiProvider({ apiKey: "test", rpm: 0, fetch: fakeFetch });
    await expect(
      provider.generate({ role: "judge", system: "s", user: "u", schema: Verdict }),
    ).rejects.toThrow(/declined/);
  });
});

describe("Gemini quota handling", () => {
  it("parses retry delays", async () => {
    const { parseRetryDelayMs } = await import("../src/providers/gemini.js");
    expect(parseRetryDelayMs("Please retry in 15h35m59.003s.")).toBe(((15 * 60 + 35) * 60 + 59.003) * 1000);
    expect(parseRetryDelayMs("Please retry in 12.5s.")).toBe(12_500);
    expect(parseRetryDelayMs("no hint")).toBeUndefined();
  });

  it("stops on a daily quota instead of retrying", async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: "Generate content requests per day limit exceeded on Free Tier. Please retry in 15h35m59s.",
          },
        }),
        { status: 429, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const provider = geminiProvider({ apiKey: "test", rpm: 0, fetch: fakeFetch });
    await expect(provider.generate({ role: "judge", system: "s", user: "u", schema: Verdict })).rejects.toThrow(
      /daily quota/,
    );
    expect(calls).toBe(1);
  });
});
