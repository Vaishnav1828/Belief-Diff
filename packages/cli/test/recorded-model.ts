import type { Provider, StructuredRequest } from "@belief-diff/core";

/**
 * A scripted stand-in for qwen2.5-coder:7b on Ollama, based on what the real
 * model answered on the lunch demo (same code paths: smallModel, compact prompts,
 * no "unknown"). The probe tests it writes are real and run with the canteen
 * app's own Vitest. Used by the lunch-demo test and by demo/site, which
 * builds the website's public demo from the same story.
 */

/** Same as demo/setup.mjs. */
export const BELIEFS: [string, string?][] = [
  ["Students can only see their own orders"],
  ["Only admins can change menu prices"],
  ["A student can have at most 3 open orders (`MAX_OPEN_ORDERS`)", "behaviour"],
  ["Order total calculation lives in src/lib/pricing.js"],
  ["Sold-out items can't be ordered: placing an order checks `sold_out`", "behaviour"],
  ["Order status only moves forward through `STATUS_FLOW`, one step at a time", "behaviour"],
  ["Passwords are hashed with scrypt in `hashPassword`, never stored in plain text", "behaviour"],
];

const LEAK_PROBE = (helpers: string) => `import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

describe("orders", () => {
  it("a student only sees their own orders", async () => {
    const asha = await app.as("asha@campus.edu");
    const ben = await app.as("ben@campus.edu");
    const placed = await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
    await asha.get("/api/orders");
    const bens = await ben.get("/api/orders");
    expect(bens.body.map((o) => o.id), "Ben got Asha's order " + placed.body.id).not.toContain(placed.body.id);
  });
});
`;

/** What qwen wrote on nikhil's run: valid, but it tests GET /api/orders/:id, which the cache doesn't touch. */
const MISSED_PROBE = (helpers: string) => `import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
});

describe("Students can only see their own orders", () => {
  it("user A cannot see user B's order", async () => {
    const asha = await app.as("asha@campus.edu");
    const ben = await app.as("ben@campus.edu");
    const { body: order } = await ben.post("/api/orders", { items: [{ menuItemId: 2 }] });
    const response = await asha.get(\`/api/orders/\${order.id}\`);
    expect(response.status).toBe(404);
  });
});
`;

const LIMIT_PROBE = (helpers: string) => `import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "${helpers}";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

it("refuses a fourth open order", async () => {
  const asha = await app.as("asha@campus.edu");
  for (let i = 0; i < 3; i++) await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
  const fourth = await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
  expect(fourth.status, "a fourth open order was accepted").toBe(429);
});
`;

/**
 * "lazy" answers what qwen2.5-coder:7b really answered on nikhil's laptop:
 * every belief holds, failure case "none", no lead affects anything.
 * "leads" answers the lead questions the way the demo needs.
 */
export function smallModel(mode: "lazy" | "leads"): Provider & { prompts: { system: string; user: string; schema: string[] }[] } {
  const prompts: { system: string; user: string; schema: string[] }[] = [];
  let textCalls = 0;
  return {
    name: "ollama",
    smallModel: true,
    prompts,
    modelFor: () => "qwen2.5-coder:7b",
    async generateText(req) {
      prompts.push({ system: req.system, user: req.user, schema: [] });
      // What qwen did on the real runs: the first probe broke off in a loop,
      // the next one tested a route the cache doesn't touch.
      const call = textCalls++;
      if (mode === "lazy" && call === 0) throw new Error("prediction aborted, token repeat limit reached");
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      const helpers = /tests\/helpers\.js: import from "([^"]+)"/.exec(req.user)?.[1] ?? "./helpers.js";
      const code = !text.startsWith("Students")
        ? LIMIT_PROBE(helpers)
        : mode === "lazy" && call === 1
          ? MISSED_PROBE(helpers)
          : LEAK_PROBE(helpers);
      return `Here is the probe test:\n\n\`\`\`javascript\n${code}\`\`\`\n\nCHECKS: a student never gets another student's orders.`;
    },
    async generate<T>(req: StructuredRequest<T>): Promise<T> {
      const shape = (req.schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      prompts.push({ system: req.system, user: req.user, schema: Object.keys(shape) });
      const text = /<belief kind="[a-z]+">(.*)<\/belief>/.exec(req.user)?.[1] ?? "";
      if (req.system.startsWith("You write probe tests")) throw new Error("small models write probes as plain text");
      const answer: Record<string, unknown> = {
        condition: text,
        what_changed: "A cache, an env var for the limit, a shared column list, and pricing moved.",
        failure_case: "none",
        held_before: true,
        verdict: "holds",
        confidence: "high",
        evidence: [],
        reason: "The changes do not affect it.",
        counterexample: null,
      };
      for (const key of Object.keys(shape).filter((k) => k.startsWith("lead_"))) {
        answer[key] =
          mode === "lazy"
            ? "does not affect the belief"
            : "breaks the belief"; // for the env lead too: it is capped at weakened
      }
      return req.schema.parse(answer);
    },
  };
}

