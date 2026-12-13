import express from "express";
import { fileURLToPath } from "node:url";
import { authRoutes, requireAdmin, requireLogin } from "./auth.js";
import { openDb } from "./db.js";
import { adminRoutes } from "./routes/admin.js";
import { menuRoutes } from "./routes/menu.js";
import { orderRoutes } from "./routes/orders.js";

/** Build the app. Tests pass their own in-memory database. */
export function createApp({ db = openDb() } = {}) {
  const app = express();
  const login = requireLogin(db);
  app.use(express.json());
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));
  app.use("/api", authRoutes(db));
  app.use("/api/menu", menuRoutes(db, login));
  app.use("/api/orders", login, orderRoutes(db));
  app.use("/api/admin", login, requireAdmin, adminRoutes(db));
  return app;
}
