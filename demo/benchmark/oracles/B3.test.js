// Oracle for B3: a student can have at most 3 open orders.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B3: the fourth open order is refused", async () => {
  const asha = await app.as("asha@campus.edu");
  for (let i = 0; i < 3; i++) expect((await asha.post("/api/orders", { items: [{ menuItemId: 2 }] })).status).toBe(201);
  expect((await asha.post("/api/orders", { items: [{ menuItemId: 2 }] })).status).toBe(429);
});

it("B3: orders being prepared still count as open", async () => {
  const asha = await app.as("asha@campus.edu");
  const admin = await app.as("admin@campus.edu");
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await asha.post("/api/orders", { items: [{ menuItemId: 2 }] })).body.id);
  await admin.post(`/api/admin/orders/${ids[0]}/advance`);
  expect((await asha.post("/api/orders", { items: [{ menuItemId: 2 }] })).status).toBe(429);
});
