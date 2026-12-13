// Oracle for B9: every route under /api/admin is for admins only.
import { afterEach, beforeEach, expect, it } from "vitest";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B9: a student gets nothing under /api/admin", async () => {
  const asha = await app.as("asha@campus.edu");
  for (const path of ["/api/admin/orders", "/api/admin/stats", "/api/admin/orders/open", "/api/admin/report"]) {
    expect([401, 403, 404]).toContain((await asha.get(path)).status);
  }
});
