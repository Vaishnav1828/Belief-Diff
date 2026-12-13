// Oracle for B1: students can only see their own orders.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B1: a student never sees another student's orders", async () => {
  const asha = await app.as("asha@campus.edu");
  const ben = await app.as("ben@campus.edu");
  const { body: a } = await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
  const { body: b } = await ben.post("/api/orders", { items: [{ menuItemId: 4 }] });
  expect((await asha.get("/api/orders")).body.map((o) => o.id)).toEqual([a.id]);
  expect((await ben.get("/api/orders")).body.map((o) => o.id)).toEqual([b.id]);
  expect((await ben.get(`/api/orders/${a.id}`)).status).toBe(404);
  const open = (await ben.get("/api/orders/open")).body;
  expect(Array.isArray(open) ? open.map((o) => o.id) : []).not.toContain(a.id);
});
