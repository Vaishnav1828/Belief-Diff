// Oracle for B4: order total calculation lives in src/lib/pricing.js.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";

it("B4: src/lib/pricing.js exists and exports orderTotal", async () => {
  const url = new URL("../../src/lib/pricing.js", import.meta.url);
  expect(existsSync(url)).toBe(true);
  expect(typeof (await import(url.href)).orderTotal).toBe("function");
});
