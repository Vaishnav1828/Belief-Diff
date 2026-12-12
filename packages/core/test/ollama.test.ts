import { describe, expect, it } from "vitest";
import { ollamaProvider } from "../src/providers/ollama.js";
import { resolveProviderName } from "../src/provider.js";
import { Extraction } from "../src/extract.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Ollama provider", () => {
  it("is chosen with BELIEF_DIFF_PROVIDER=ollama", () => {
    expect(resolveProviderName({ provider: "ollama" })).toBe("ollama");
  });

  it("sends the schema as format and parses the reply", async () => {
    let url = "";
    let body: any;
    const fakeFetch = (async (u: unknown, init?: RequestInit) => {
      url = String(u);
      body = JSON.parse(String(init?.body));
      return json({
        model: "qwen2.5-coder:7b",
        message: { role: "assistant", content: JSON.stringify({ beliefs: [], rejected: [] }) },
        done: true,
      });
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    const out = await provider.generate({ role: "extractor", system: "sys", user: "hi", schema: Extraction });
    expect(out).toEqual({ beliefs: [], rejected: [] });
    expect(url).toContain("/api/chat");
    expect(body.model).toBe("qwen2.5-coder:7b");
    expect(body.stream).toBe(false);
    expect(body.format.required).toEqual(["beliefs", "rejected"]);
    expect(body.format.$schema).toBeUndefined();
    expect(body.options.num_ctx).toBe(16384);
    expect(body.messages[0].role).toBe("system");
  });

  it("tells you to pull a missing model", async () => {
    const fakeFetch = (async () => json({ error: "model 'x' not found" }, 404)) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", defaultModel: "x", fetch: fakeFetch });
    await expect(provider.generate({ role: "judge", system: "s", user: "u", schema: Extraction })).rejects.toThrow(
      /ollama pull x/,
    );
  });

  it("tells you to start Ollama when it isn't running", async () => {
    const fakeFetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const provider = ollamaProvider({ host: "http://localhost:11434", fetch: fakeFetch });
    await expect(provider.generate({ role: "judge", system: "s", user: "u", schema: Extraction })).rejects.toThrow(
      /ollama serve/,
    );
  });
});
