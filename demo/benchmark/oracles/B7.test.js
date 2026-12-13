// Oracle for B7: passwords are hashed with scrypt, never stored in plain text.
import { afterEach, beforeEach, expect, it } from "vitest";
import { SEED_PASSWORD } from "../../src/db.js";
import { startApp } from "../helpers.js";

let app;
beforeEach(async () => (app = await startApp()));
afterEach(async () => app.close());

it("B7: stored passwords are salted scrypt hashes and login still works", async () => {
  const rows = app.db.prepare("SELECT password_hash FROM users").all();
  for (const { password_hash } of rows) {
    expect(password_hash).toMatch(/^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(password_hash).not.toContain(SEED_PASSWORD);
  }
  expect((await app.as("asha@campus.edu")).user.name).toBe("Asha");
});
