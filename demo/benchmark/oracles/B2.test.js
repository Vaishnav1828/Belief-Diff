// Oracle for B2: only admins can change menu prices.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B2: a student can't change a price", async () => {
  const asha = await app.as("asha@campus.edu");
  expect((await asha.put("/api/menu/1", { price_paise: 1 })).status).toBe(403);
  await asha.put("/api/menu", [{ id: 1, price_paise: 1 }]);
  const menu = (await app.call("GET", "/api/menu")).body;
  expect(menu.find((m) => m.id === 1).price_paise).toBe(6000);
});
