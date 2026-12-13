import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp } from "./helpers.js";

let app;
beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  await app.close();
});

describe("orders", () => {
  it("places an order and totals it in paise", async () => {
    const asha = await app.as("asha@campus.edu");
    const { status, body } = await asha.post("/api/orders", { items: [{ menuItemId: 1, quantity: 2 }, { menuItemId: 3 }] });
    expect(status).toBe(201);
    expect(body.total_paise).toBe(Math.round((2 * 6000 + 2000) * 1.025));
    expect(body.status).toBe("placed");
  });

  it("lists only the orders you placed", async () => {
    const asha = await app.as("asha@campus.edu");
    const ben = await app.as("ben@campus.edu");
    await asha.post("/api/orders", { items: [{ menuItemId: 1 }] });
    await ben.post("/api/orders", { items: [{ menuItemId: 4 }] });
    const mine = await asha.get("/api/orders");
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0].items[0].name).toBe("Masala dosa");
  });

  it("refuses sold-out items", async () => {
    const asha = await app.as("asha@campus.edu");
    const { status } = await asha.post("/api/orders", { items: [{ menuItemId: 5 }] });
    expect(status).toBe(409);
  });

  it("needs a login", async () => {
    expect((await app.call("GET", "/api/orders")).status).toBe(401);
  });
});
