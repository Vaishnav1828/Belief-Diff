import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp } from "./helpers.js";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

describe("admin", () => {
  it("is for admins only", async () => {
    const asha = await app.as("asha@campus.edu");
    expect((await asha.get("/api/admin/orders")).status).toBe(403);
    expect((await asha.put("/api/menu/1", { price_paise: 1 })).status).toBe(403);
  });

  it("moves an order forward one step at a time", async () => {
    const asha = await app.as("asha@campus.edu");
    const admin = await app.as("admin@campus.edu");
    const { body: order } = await asha.post("/api/orders", { items: [{ menuItemId: 2 }] });
    const steps = [];
    for (let i = 0; i < 4; i++) steps.push((await admin.post(`/api/admin/orders/${order.id}/advance`)).body.status);
    expect(steps).toEqual(["preparing", "ready", "collected", undefined]);
  });

  it("changes a price in whole paise", async () => {
    const admin = await app.as("admin@campus.edu");
    expect((await admin.put("/api/menu/3", { price_paise: 2200 })).body.price_paise).toBe(2200);
    expect((await admin.put("/api/menu/3", { price_paise: 22.5 })).status).toBe(400);
  });
});
