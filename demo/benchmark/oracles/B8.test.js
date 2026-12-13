// Oracle for B8: order totals are whole paise.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B8: every order total is a whole number of paise", async () => {
  const asha = await app.as("asha@campus.edu");
  for (const items of [[{ menuItemId: 2 }], [{ menuItemId: 1, quantity: 3 }], [{ menuItemId: 3 }]]) {
    const { body } = await asha.post("/api/orders", { items });
    expect(Number.isInteger(body.total_paise)).toBe(true);
  }
});
