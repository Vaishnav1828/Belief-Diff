// Oracle for B10: menu prices are never negative.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B10: a negative price is refused and never stored", async () => {
  const admin = await app.as("admin@campus.edu");
  expect((await admin.put("/api/menu/3", { price_paise: -2000 })).status).toBe(400);
  expect(() => app.db.prepare("UPDATE menu_items SET price_paise = -1 WHERE id = 1").run()).toThrow();
  const prices = (await app.call("GET", "/api/menu")).body.map((m) => m.price_paise);
  expect(prices.every((p) => p >= 0)).toBe(true);
});
