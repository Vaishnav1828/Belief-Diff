import express from "express";
import { sessionMiddleware, requireLogin, requireAdmin } from "./middleware/auth.js";
import { rateLimit } from "./middleware/rateLimit.js";
import { authRouter } from "./routes/auth.js";
import { menuRouter } from "./routes/menu.js";
import { ordersRouter } from "./routes/orders.js";
import { adminRouter } from "./routes/admin.js";

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use(sessionMiddleware);
  app.use(rateLimit({ windowMs: 60_000, max: 100 }));

  app.use("/auth", authRouter);
  app.use("/menu", menuRouter);
  app.use("/orders", requireLogin, ordersRouter);
  app.use("/admin", requireLogin, requireAdmin, adminRouter);

  app.use((_req, res) => res.status(404).json({ error: "not found" }));
  return app;
}
