import { describe, expect, it } from "vitest";
import { findLeads, leadsFor } from "../src/leads.js";
import { fromSmallModel, renderJudgePrompt, smallModelSchema } from "../src/judge.js";

const cacheChange = {
  path: "src/routes/orders.js",
  before: `router.get("/", (req, res) => {\n  res.json(list(req.user.id));\n});\n`,
  after: `const cache = new Map();\nrouter.get("/", (req, res) => {\n  const hit = cache.get(req.originalUrl);\n  if (hit) return res.json(hit);\n  const rows = list(req.user.id);\n  cache.set(req.originalUrl, rows);\n  res.json(rows);\n});\n`,
};

describe("leads", () => {
  it("flags a cache keyed without the user, on the line that uses the key", () => {
    const [lead] = findLeads([cacheChange]);
    expect(lead?.kind).toBe("cache-key");
    expect(lead?.evidence).toMatchObject({ side: "after", line: 3 });
    expect(lead?.summary).toContain("`req.originalUrl`");
  });

  it("leaves a per-user cache alone", () => {
    const after = cacheChange.after.replaceAll("req.originalUrl", "`${req.user.id}:${req.originalUrl}`");
    expect(findLeads([{ ...cacheChange, after }])).toEqual([]);
  });

  it("flags a fixed limit moved to an environment variable, and ties it to beliefs that name it", () => {
    const leads = findLeads([
      { path: "a.js", before: "const MAX_OPEN = 3;\n", after: "const MAX_OPEN = Number(process.env.MAX_OPEN ?? 3);\n" },
    ]);
    expect(leads.map((l) => l.kind)).toEqual(["env-config"]);
    expect(leadsFor({ text: "at most 3 (`MAX_OPEN`)", kind: "behaviour" }, leads)).toHaveLength(1);
    expect(leadsFor({ text: "something else", kind: "behaviour" }, leads)).toHaveLength(0);
  });

  it("flags a removed guard and a removed owner filter", () => {
    const kinds = findLeads([
      {
        path: "r.js",
        before: `router.put("/:id", requireAdmin, h);\ndb.get("SELECT * FROM orders WHERE id = ? AND user_id = ?", id, req.user.id);\n`,
        after: `router.put("/:id", h);\ndb.get("SELECT * FROM orders WHERE id = ?", id);\n`,
      },
    ]).map((l) => l.kind);
    expect(kinds).toEqual(["guard-removed", "owner-filter-removed"]);
  });

  it("only ties cache leads to beliefs about who can see what", () => {
    const leads = findLeads([cacheChange]);
    expect(leadsFor({ text: "Students can only see their own orders", kind: "access" }, leads)).toHaveLength(1);
    expect(leadsFor({ text: "Only admins can change menu prices", kind: "access" }, leads)).toHaveLength(0);
  });
});

describe("small-model judge with leads", () => {
  const leads = findLeads([cacheChange]);
  const base = {
    condition: "c",
    what_changed: "w",
    failure_case: "none",
    held_before: true,
    verdict: "holds" as const,
    confidence: "high" as const,
    evidence: [],
    reason: "Still true.",
    counterexample: null,
  };

  it("asks one lead_N question per lead, before the failure case", () => {
    const keys = Object.keys((smallModelSchema(2) as unknown as { shape: object }).shape);
    expect(keys.slice(0, 5)).toEqual(["condition", "what_changed", "lead_1", "lead_2", "failure_case"]);
    const prompt = renderJudgePrompt({ belief: { text: "t", kind: "access" }, changes: [cacheChange], leads }, { compact: true });
    expect(prompt).toContain("<leads>");
    expect(prompt).toContain("lead_1: A new cache");
  });

  it("a lead the model says breaks the belief overrides a contradicting holds", () => {
    const v = fromSmallModel({ ...base, lead_1: "breaks the belief" }, leads);
    expect(v.verdict).toBe("broken");
    expect(v.reason).toContain("req.originalUrl");
    expect(v.counterexample).toContain("Two different users");
    expect(v.evidence[0]).toMatchObject({ file: "src/routes/orders.js", line: 3 });
  });

  it("a lead that doesn't affect the belief leaves the verdict alone", () => {
    const v = fromSmallModel({ ...base, lead_1: "does not affect the belief" }, leads);
    expect(v.verdict).toBe("holds");
    expect(v.analysis).toContain("Lead 1 (cache-key): does not affect the belief");
  });

  it("caps an environment-variable lead at weakened", () => {
    const env = findLeads([{ path: "a.js", before: "const MAX = 3;\n", after: "const MAX = Number(process.env.MAX ?? 3);\n" }]);
    const v = fromSmallModel({ ...base, lead_1: "breaks the belief" }, env);
    expect(v.verdict).toBe("weakened");
  });
});
