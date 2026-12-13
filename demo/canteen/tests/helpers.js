import { createApp } from "../src/app.js";
import { SEED_PASSWORD, openDb } from "../src/db.js";

/**
 * Start the app on a free port with a fresh in-memory database.
 * Returns a tiny client: as(email) logs in and returns get/post/put helpers.
 */
export async function startApp() {
  const db = openDb();
  const server = createApp({ db }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, token, body) {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text; // Express's HTML 404 page, for example
    }
    return { status: res.status, body: parsed };
  }

  async function as(email) {
    const { body } = await call("POST", "/api/login", undefined, { email, password: SEED_PASSWORD });
    if (!body.token) throw new Error(`Couldn't log in as ${email}`);
    return {
      user: body.user,
      get: (path) => call("GET", path, body.token),
      post: (path, data) => call("POST", path, body.token, data ?? {}),
      put: (path, data) => call("PUT", path, body.token, data ?? {}),
    };
  }

  return { db, base, as, call, close: () => new Promise((resolve) => server.close(resolve)) };
}
