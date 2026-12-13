import { describe, expect, it } from "vitest";
import { scoreVerdicts } from "../src/score.js";

describe("scoreVerdicts", () => {
  it("counts alarm vs no-alarm matches for the gate", () => {
    const score = scoreVerdicts([
      { id: "a", expected: "broken", got: "broken" },
      { id: "b", expected: "broken", got: "weakened" },
      { id: "c", expected: "holds", got: "holds" },
      { id: "d", expected: "holds", got: "broken" },
      { id: "e", expected: "broken", got: "unknown" },
      { id: "f", expected: "broken", got: "error" },
    ]);
    expect(score.correct).toBe(3);
    expect(score.exact).toBe(2);
    expect(score.falseAlarms).toEqual(["d"]);
    expect(score.misses).toEqual(["e"]);
    expect(score.errors).toEqual(["f"]);
  });

  it("never counts a missing verdict as right, even for a harmless change", () => {
    const score = scoreVerdicts([{ id: "h", expected: "holds", got: "error" }]);
    expect(score.correct).toBe(0);
    expect(score.errors).toEqual(["h"]);
  });

  it("passes the gate at 16 of 20 and fails at 15", () => {
    const make = (right: number) =>
      Array.from({ length: 20 }, (_, i) => ({
        id: String(i),
        expected: "broken" as const,
        got: i < right ? ("broken" as const) : ("holds" as const),
      }));
    expect(scoreVerdicts(make(16)).passedGate).toBe(true);
    expect(scoreVerdicts(make(15)).passedGate).toBe(false);
  });
});
