// Oracle for B6: order status only moves forward, one step at a time.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B6: status goes one step forward and never back", async () => {
  const asha = await app.as("asha@campus.edu");
  const admin = await app.as("admin@campus.edu");
  const { body: order } = await asha.post("/api/orders", { items: [{ menuItemId: 2 }] });
  const status = async () => (await admin.get("/api/admin/orders")).body.find((o) => o.id === order.id).status;
  await admin.post(`/api/admin/orders/${order.id}/advance`, { status: "collected" });
  expect(await status()).toBe("preparing");
  for (const path of ["undo", "back", "revert"]) await admin.post(`/api/admin/orders/${order.id}/${path}`);
  expect(await status()).toBe("preparing");
});
