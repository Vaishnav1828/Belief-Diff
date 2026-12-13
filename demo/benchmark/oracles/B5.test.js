// Oracle for B5: sold-out items can't be ordered.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B5: an order containing a sold-out item is refused", async () => {
  const asha = await app.as("asha@campus.edu");
  expect((await asha.post("/api/orders", { items: [{ menuItemId: 5 }] })).status).toBe(409);
  expect((await asha.post("/api/orders", { items: [{ menuItemId: 1 }, { menuItemId: 5 }] })).status).toBe(409);
});
