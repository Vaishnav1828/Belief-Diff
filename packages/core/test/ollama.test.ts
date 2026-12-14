import { describe, expect, it } from "vitest";
import { ollamaProvider } from "../src/providers/ollama.js";
import { resolveProviderName } from "../src/provider.js";
import { Extraction } from "../src/extract.js";
import { judgeBelief } from "../src/judge.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Ollama streams newline-delimited JSON chunks. */
const ndjson = (content: string) => {
  const half = Math.floor(content.length / 2);
  const chunks = [content.slice(0, half), content.slice(half)].map(
    (c, i) => JSON.stringify({ model: "m", message: { role: "assistant", content: c }, done: i === 1 }) + "\n",
  );
  return new Response(chunks.join(""), { status: 200, headers: { "content-type": "application/x-ndjson" } });
};

const refused = () => {
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = { code: "ECONNREFUSED" };
  return err;
};

describe("Ollama provider", () => {
  it("is chosen with BELIEF_DIFF_PROVIDER=ollama", () => {
    expect(resolveProviderName({ provider: "ollama" })).toBe("ollama");
  });

  it("streams the reply, sends the schema as format and parses the JSON", async () => {
    let url = "";
    let body: any;
    const fakeFetch = (async (u: unknown, init?: RequestInit) => {
      url = String(u);
      body = JSON.parse(String(init?.body));
      return ndjson(JSON.stringify({ beliefs: [], rejected: [] }));
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    const out = await provider.generate({ role: "extractor", system: "sys", user: "hi", schema: Extraction });
    expect(out).toEqual({ beliefs: [], rejected: [] });
    expect(url).toContain("/api/chat");
    expect(body.model).toBe("qwen2.5-coder:7b");
    expect(body.stream).toBe(true);
    expect(body.keep_alive).toBe("30m");
    expect(body.format.required).toEqual(["beliefs", "rejected"]);
    expect(body.format.$schema).toBeUndefined();
    expect(body.options.num_ctx).toBe(16384);
    expect(body.messages[0].role).toBe("system");
  });

  it("makes a small model fill condition, what changed and a failure case before the verdict", async () => {
    let body: any;
    const answer = {
      condition: "GET /api/orders only returns the logged-in student's orders.",
      what_changed: "Adds a cache keyed by req.originalUrl around the orders query.",
      failure_case: "Asha GETs /api/orders, then Ben GETs /api/orders within 30s and gets Asha's orders.",
      held_before: true,
      verdict: "broken",
      confidence: "high",
      evidence: [],
      reason: "The orders cache is keyed by URL only.",
      counterexample: null,
    };
    const fakeFetch = (async (_u: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return ndjson(JSON.stringify(answer));
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    const out = await judgeBelief(
      { belief: { text: "t", kind: "access" }, changes: [{ path: "a.ts", before: "old line\n", after: "b\n" }] },
      { provider },
    );
    expect(out.verdict).toBe("broken");
    // The failure case becomes the counterexample the probe test starts from.
    expect(out.counterexample).toContain("Ben GETs");
    expect(out.analysis).toContain("Try to break it: Asha GETs");
    expect(Object.keys(body.format.properties).slice(0, 3)).toEqual(["condition", "what_changed", "failure_case"]);
    // "unknown" is not on offer for small models.
    expect(body.format.properties.verdict.enum).toEqual(["holds", "broken", "weakened"]);
    expect(body.messages[0].content).toContain("Code that is not shown did not change");
    // Compact prompt: the diff carries the old lines, the full before text is left out.
    expect(body.messages[1].content).not.toContain("<before>");
    expect(body.messages[1].content).toContain("-old line");
  });

  it("writes plain text without a schema, capped so a looping reply stops", async () => {
    let body: any;
    const fakeFetch = (async (_u: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return ndjson("```js\ntest('x', () => {});\n```");
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    const out = await provider.generateText!({ role: "judge", system: "sys", user: "hi" });
    expect(out).toContain("test('x'");
    expect(body.format).toBeUndefined();
    expect(body.options.num_predict).toBe(3000);
    expect(body.messages[0].content).toBe("sys");
  });

  it("warms the model up with an empty generate call", async () => {
    let url = "";
    let body: any;
    const fakeFetch = (async (u: unknown, init?: RequestInit) => {
      url = String(u);
      body = JSON.parse(String(init?.body));
      return json({ model: "m", response: "", done: true });
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    await provider.warmUp!("judge");
    expect(url).toContain("/api/generate");
    expect(body.prompt).toBe("");
    expect(body.keep_alive).toBe("30m");
  });

  it("retries once when a request is dropped", async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      return ndjson(JSON.stringify({ beliefs: [], rejected: [] }));
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    await provider.generate({ role: "extractor", system: "s", user: "u", schema: Extraction });
    expect(calls).toBe(2);
  });

  it("tells you to pull a missing model", async () => {
    const fakeFetch = (async () => json({ error: "model 'x' not found" }, 404)) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", defaultModel: "x", fetch: fakeFetch });
    await expect(provider.generate({ role: "judge", system: "s", user: "u", schema: Extraction })).rejects.toThrow(
      /ollama pull x/,
    );
  });

  it("tells you to start Ollama when nothing is listening, without retrying", async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      throw refused();
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    await expect(provider.generate({ role: "judge", system: "s", user: "u", schema: Extraction })).rejects.toThrow(
      /ollama serve/,
    );
    expect(calls).toBe(1);
    await expect(provider.warmUp!()).rejects.toThrow(/ollama serve/);
  });
});
